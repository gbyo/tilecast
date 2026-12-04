//! The native plugin services this Edge build provides
//! (docs/plugin-player-reports.md, docs/tilecast-edge.md §4.3).
//!
//! * Core's `player.report@1` queue, always.
//! * `player.serial@1` when the operator assigned a serial device in the
//!   `[serial]` configuration. Without one, a contribution that requires it
//!   stays unsupported.
use std::sync::Arc;
use std::time::Duration;

use edge_platform::serial::{SerialDevice, SerialFailure};
use player_core::{NativeServices, PluginReports, SerialError, SerialPort, SerialService};

use crate::config::SerialConfig;

struct AssignedSerial(SerialDevice);

fn error(failure: SerialFailure) -> SerialError {
    match failure {
        SerialFailure::Unavailable => SerialError::Unavailable,
        SerialFailure::TooLarge => SerialError::TooLarge,
        SerialFailure::Io => SerialError::Io,
    }
}

impl SerialPort for AssignedSerial {
    fn write(&self, data: &[u8]) -> Result<(), SerialError> {
        self.0.write(data).map_err(error)
    }

    fn read(&self, max: usize, wait: Duration) -> Result<Vec<u8>, SerialError> {
        self.0.read(max, wait).map_err(error)
    }
}

pub fn native_services(serial: &SerialConfig, reports: PluginReports) -> NativeServices {
    let services = NativeServices::new().with_reports(reports);
    match serial.device.as_deref().and_then(|name| SerialDevice::new(name, serial.baud)) {
        Some(device) => services.provide::<SerialService>(Arc::new(AssignedSerial(device))),
        None => services,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serial_is_provided_only_for_an_assigned_device() {
        let reports = PluginReports::channel().0;
        let none = native_services(&SerialConfig::default(), reports.clone());
        assert!(none.capabilities().is_empty());
        let assigned = SerialConfig { device: Some("ttyUSB0".into()), baud: 9_600 };
        assert_eq!(native_services(&assigned, reports).capabilities(), vec![("player.serial".to_owned(), 1)]);
    }
}
