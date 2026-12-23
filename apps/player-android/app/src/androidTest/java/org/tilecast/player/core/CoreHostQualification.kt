package org.tilecast.player.core

import org.junit.runner.RunWith
import org.junit.runners.Suite
import org.tilecast.player.conformance.MediaRangeWebViewTest
import org.tilecast.player.conformance.SecureHostPathTest
import org.tilecast.player.live.LiveH264DeviceTest

/** Extended validation uses the installed debug APK and its production Core. */
@RunWith(Suite::class)
@Suite.SuiteClasses(
    PlayerCoreHostDeviceTest::class,
    CorePairingDeviceTest::class,
    PairingRestartDeviceTest::class,
    ServerLinkDeviceTest::class,
    LinkResilienceDeviceTest::class,
    SocketPushLossDeviceTest::class,
    ConfigSyncDeviceTest::class,
    ConfigUpgradeDeviceTest::class,
    CommandsDeviceTest::class,
    CasQualifyDeviceTest::class,
    StateIntegrityDeviceTest::class,
    LegacyImportDeviceTest::class,
    ManifestSyncDeviceTest::class,
    ManifestReplaceDeviceTest::class,
    CorruptMediaDeviceTest::class,
    SelectionDeviceTest::class,
    RendererLifecycleDeviceTest::class,
    RendererDeviceTest::class,
    ActivityTelemetryDeviceTest::class,
    TelemetryPersistenceDeviceTest::class,
    WindowCaptureDeviceTest::class,
    PreviewDeviceTest::class,
    LiveStreamDeviceTest::class,
    WatchLiveReplaceDeviceTest::class,
    LiveH264DeviceTest::class,
    WidgetFrameDeviceTest::class,
    PluginFrameDeviceTest::class,
    SecureHostPathTest::class,
    MediaRangeWebViewTest::class,
)
class CoreHostQualification
