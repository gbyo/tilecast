//! The one serial device an operator assigns to an Edge screen, for the
//! `player.serial@1` native plugin service (docs/tilecast-edge.md §4.3).
//!
//! * The device is a USB serial adapter, `/dev/ttyUSBn` or `/dev/ttyACMn`.
//!   The path is built here from a validated name only, never from a string
//!   that came from the Server, a plugin, or IPC.
//! * It is opened without following a final symbolic link, and the open
//!   file must be a character device. udev gives these nodes to the
//!   `tilecast-serial` group, which only `tilecast-edge.service` joins, and
//!   the unit's device cgroup allows only `ttyUSB` and `ttyACM`.
//! * The port is raw 8N1 at one of [`BAUD_RATES`]. A failed transfer closes
//!   the device, and the next transfer opens it again, so an adapter that is
//!   unplugged and plugged in again recovers.
use std::fs::File;
use std::io::{Read as _, Write as _};
use std::os::unix::fs::{FileTypeExt as _, OpenOptionsExt as _};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::fs::OFlags;
use rustix::termios::{OptionalActions, tcgetattr, tcsetattr};

/// The speeds an operator can configure.
pub const BAUD_RATES: &[u32] = &[1_200, 2_400, 4_800, 9_600, 19_200, 38_400, 57_600, 115_200];
/// The most bytes one read or write moves. Player Core holds the same bound.
pub const MAX_TRANSFER: usize = 4 * 1024;
/// The longest one read waits.
pub const MAX_READ_WAIT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum SerialFailure {
    #[error("the serial device is not available")]
    Unavailable,
    #[error("the transfer is outside its limit")]
    TooLarge,
    #[error("the serial device failed")]
    Io,
}

/// Whether `name` is a serial adapter name this module opens: `ttyUSB` or
/// `ttyACM` and a number from 0 to 255.
pub fn valid_device_name(name: &str) -> bool {
    let digits = name.strip_prefix("ttyUSB").or_else(|| name.strip_prefix("ttyACM"));
    digits.is_some_and(|digits| {
        !digits.is_empty()
            && digits.len() <= 3
            && digits.bytes().all(|byte| byte.is_ascii_digit())
            && (digits == "0" || !digits.starts_with('0'))
            && digits.parse::<u16>().is_ok_and(|number| number <= 255)
    })
}

#[derive(Debug)]
pub struct SerialDevice {
    path: PathBuf,
    baud: u32,
    file: Mutex<Option<File>>,
}

impl SerialDevice {
    /// The assigned device. It is opened at the first transfer.
    pub fn new(name: &str, baud: u32) -> Option<Self> {
        (valid_device_name(name) && BAUD_RATES.contains(&baud)).then(|| Self {
            path: PathBuf::from("/dev").join(name),
            baud,
            file: Mutex::new(None),
        })
    }

    fn open(&self) -> std::io::Result<File> {
        let flags = OFlags::NOFOLLOW | OFlags::NOCTTY | OFlags::CLOEXEC | OFlags::NONBLOCK;
        let file =
            std::fs::OpenOptions::new().read(true).write(true).custom_flags(flags.bits() as i32).open(&self.path)?;
        if !file.metadata()?.file_type().is_char_device() {
            return Err(std::io::Error::other("not a character device"));
        }
        let mut termios = tcgetattr(&file)?;
        termios.make_raw();
        termios.set_speed(self.baud)?;
        tcsetattr(&file, OptionalActions::Now, &termios)?;
        Ok(file)
    }

    /// Runs `transfer` on the open device, opening it first when needed. A
    /// failure closes it.
    fn with_file<T>(&self, transfer: impl FnOnce(&mut File) -> std::io::Result<T>) -> Result<T, SerialFailure> {
        let mut slot = self.file.lock().unwrap_or_else(|poison| poison.into_inner());
        if slot.is_none() {
            *slot = Some(self.open().map_err(|_| SerialFailure::Unavailable)?);
        }
        let result = transfer(slot.as_mut().expect("opened above"));
        if result.is_err() {
            *slot = None;
        }
        result.map_err(|_| SerialFailure::Io)
    }

    pub fn write(&self, data: &[u8]) -> Result<(), SerialFailure> {
        if data.len() > MAX_TRANSFER {
            return Err(SerialFailure::TooLarge);
        }
        self.with_file(|file| {
            let mut written = 0;
            while written < data.len() {
                match file.write(&data[written..]) {
                    Ok(0) => return Err(std::io::ErrorKind::WriteZero.into()),
                    Ok(count) => written += count,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        wait(file, PollFlags::OUT, Duration::from_secs(1))?;
                    }
                    Err(error) => return Err(error),
                }
            }
            Ok(())
        })
    }

    pub fn read(&self, max: usize, wait_for: Duration) -> Result<Vec<u8>, SerialFailure> {
        if max == 0 || max > MAX_TRANSFER || wait_for > MAX_READ_WAIT {
            return Err(SerialFailure::TooLarge);
        }
        self.with_file(|file| {
            if !wait(file, PollFlags::IN, wait_for)? {
                return Ok(Vec::new());
            }
            let mut buffer = vec![0; max];
            match file.read(&mut buffer) {
                Ok(count) => {
                    buffer.truncate(count);
                    Ok(buffer)
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => Ok(Vec::new()),
                Err(error) => Err(error),
            }
        })
    }
}

/// Waits until the device is ready for `flags`. A hang-up or an error on
/// the device is an error, so the device is closed and opened again.
fn wait(file: &File, flags: PollFlags, timeout: Duration) -> std::io::Result<bool> {
    let mut fds = [PollFd::new(file, flags)];
    let timeout = Timespec::try_from(timeout).map_err(|_| std::io::Error::other("timeout"))?;
    let ready = poll(&mut fds, Some(&timeout))?;
    let events = fds[0].revents();
    if events.intersects(PollFlags::HUP | PollFlags::ERR | PollFlags::NVAL) {
        return Err(std::io::Error::other("the serial device went away"));
    }
    Ok(ready > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_usb_serial_adapter_names_are_accepted() {
        for name in ["ttyUSB0", "ttyACM1", "ttyUSB255"] {
            assert!(valid_device_name(name), "{name}");
        }
        for name in ["", "ttyS0", "ttyUSB", "ttyUSB01", "ttyUSB256", "ttyUSB0/../sda", "/dev/ttyUSB0", "ttyACM-1"] {
            assert!(!valid_device_name(name), "{name}");
        }
    }

    #[test]
    fn the_speed_and_transfer_bounds_hold_before_any_open() {
        assert!(SerialDevice::new("ttyUSB0", 9_600).is_some());
        assert!(SerialDevice::new("ttyUSB0", 300).is_none());
        assert!(SerialDevice::new("ttyS0", 9_600).is_none());
        let device = SerialDevice::new("ttyUSB0", 9_600).unwrap();
        assert_eq!(device.write(&[0; MAX_TRANSFER + 1]), Err(SerialFailure::TooLarge));
        assert_eq!(device.read(0, Duration::from_millis(1)), Err(SerialFailure::TooLarge));
        assert_eq!(device.read(1, MAX_READ_WAIT + Duration::from_millis(1)), Err(SerialFailure::TooLarge));
    }
}
