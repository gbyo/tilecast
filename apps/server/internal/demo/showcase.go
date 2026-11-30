package demo

import (
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/layouts"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
)

// ScenarioNinetySix is a fictional campus intended for product demonstrations.
// The kitchen-sink scenario remains the regression fixture for failure states.
const ScenarioNinetySix = "ninety-six"

const showcaseTimezone = "America/New_York"

func init() {
	register(Scenario{
		Name: ScenarioNinetySix, Description: "A healthy Wildcat campus with coordinated signage and schedules.",
		organization: "Ninety Six • Sample Campus", seed: seedShowcase, screens: showcaseScreens,
	})
}

func showcaseScreens() []ScreenSpec {
	screens := []ScreenSpec{
		{ID: IDs.CafeteriaEast, Name: "Cafeteria Left", LocationID: &IDs.HighSchool, RoomName: "Cafeteria", Device: fireTVCurrent},
		{ID: IDs.CafeteriaWest, Name: "Cafeteria Right", LocationID: &IDs.HighSchool, RoomName: "Cafeteria", Device: fireTVCurrent},
		{ID: IDs.MainHallway, Name: "Main Hallway", LocationID: &IDs.HighSchool, RoomName: "Main entrance", Device: googleTV4K},
		{ID: IDs.Library, Name: "Library", LocationID: &IDs.HighSchool, RoomName: "Media center", Device: linuxCurrent},
		{ID: IDs.FrontOffice, Name: "Front Office", LocationID: &IDs.HighSchool, RoomName: "Reception", Device: sonyBravia},
		{ID: IDs.MiddleSchoolCafeteria, Name: "Middle School Cafeteria", LocationID: &IDs.MiddleSchool, RoomName: "Cafeteria", Device: fireTVCurrent},
		{ID: IDs.MiddleSchoolHallway, Name: "Middle School Hallway", LocationID: &IDs.MiddleSchool, RoomName: "Main hallway", Device: googleTV4K},
	}
	for i := range screens {
		screens[i].State = StateOnline
		screens[i].Showcase = true
	}
	return screens
}

func seedShowcase(b *builder) error {
	if err := b.organizationSettings(map[string]any{
		"organization.short_name": "Ninety Six", "organization.timezone": showcaseTimezone,
	}); err != nil {
		return err
	}
	if err := seedPeople(b); err != nil {
		return err
	}
	for _, location := range []struct {
		id uuid.UUID
		name string
	}{
		{IDs.HighSchool, "Ninety Six High School"},
		{IDs.MiddleSchool, "Ninety Six Middle School"},
	} {
		if err := b.location(location.id, devices.LocationInput{Name: location.name, City: "Ninety Six", State: "SC", Country: "United States"}); err != nil {
			return err
		}
	}
	for _, screen := range showcaseScreens() {
		if err := b.screen(screen); err != nil {
			return err
		}
	}
	if err := b.group(IDs.CafeteriaDisplays, "Cafeterias", "Lunch menus and campus updates.", IDs.CafeteriaEast, IDs.CafeteriaWest, IDs.MiddleSchoolCafeteria); err != nil {
		return err
	}
	if err := b.group(IDs.HallwayDisplays, "Hallways", "Announcements throughout the schools.", IDs.MainHallway, IDs.MiddleSchoolHallway); err != nil {
		return err
	}
	if err := b.group(IDs.Libraries, "Library & Office", "Campus information and upcoming events.", IDs.Library, IDs.FrontOffice); err != nil {
		return err
	}
	assets := []struct {
		id uuid.UUID
		filename, title, subtitle, eyebrow string
		color uint32
	}{
		{IDs.WelcomeSlide, "wildcat-welcome.png", "Good morning, Wildcats.", "Your day at Ninety Six starts here.", "CAMPUS BULLETIN", 0x70283E},
		{IDs.LunchMenuSlide, "wildcat-lunch.png", "On the menu", "Chicken tacos  •  Black beans  •  Fresh fruit", "CAFETERIA  /  TODAY", 0x345D48},
		{IDs.HomecomingSlide, "wildcat-game.png", "Friday night lights", "Wear maroon and gold. Cheer on the Wildcats.", "WILDCAT ATHLETICS", 0x70283E},
		{IDs.LibraryHoursSlide, "wildcat-library.png", "Find your next read", "Visit the media center before or after class.", "MEDIA CENTER", 0x37546B},
		{IDs.SpiritWeekSlide, "wildcat-spirit.png", "Wildcat spirit week", "Jersey day  •  Class colors  •  Maroon and gold", "STUDENT LIFE", 0x70283E},
		{IDs.BoosterClubSlide, "wildcat-clubs.png", "Get involved", "Explore clubs, activities and volunteer opportunities.", "AROUND CAMPUS", 0x37546B},
	}
	for _, asset := range assets {
		if err := b.slides(slideAsset{ID: asset.id, Name: asset.title, Slide: slide{
			Filename: asset.filename, Title: asset.title, Subtitle: asset.subtitle, Eyebrow: asset.eyebrow,
			Background: rgb(asset.color), Accent: rgb(0xC9A34C),
		}}); err != nil {
			return err
		}
	}
	if err := b.playlist(IDs.MorningAnnouncements, "Wildcat Daily", "Announcements, campus events and school spirit.", true,
		playlistItem{Asset: IDs.WelcomeSlide, Duration: 12*time.Second},
		playlistItem{Asset: IDs.SpiritWeekSlide, Duration: 10*time.Second},
		playlistItem{Asset: IDs.BoosterClubSlide, Duration: 10*time.Second}); err != nil {
		return err
	}
	if err := b.playlist(IDs.LunchRotation, "Cafeteria Menu", "Daily lunch menu and campus announcements.", true,
		playlistItem{Asset: IDs.LunchMenuSlide, Duration: 15*time.Second},
		playlistItem{Asset: IDs.WelcomeSlide, Duration: 10*time.Second}); err != nil {
		return err
	}
	if err := b.playlist(IDs.GeneralInformation, "Around Campus", "Media center and student life.", true,
		playlistItem{Asset: IDs.LibraryHoursSlide, Duration: 12*time.Second},
		playlistItem{Asset: IDs.BoosterClubSlide, Duration: 10*time.Second}); err != nil {
		return err
	}
	if err := b.playlist(IDs.Athletics, "Wildcat Athletics", "Game day and school spirit.", true,
		playlistItem{Asset: IDs.HomecomingSlide, Duration: 12*time.Second},
		playlistItem{Asset: IDs.SpiritWeekSlide, Duration: 10*time.Second}); err != nil {
		return err
	}
	if err := b.layout(IDs.HallwaySplit, "Wildcat Hallway", "Campus announcements with a school spirit sidebar.", "landscape", 1920, 1080, true,
		layouts.Placement{ID: uuid.NewSHA1(IDs.HallwaySplit, []byte("zone")), Type: "playlistZone", Name: "Daily announcements", X: 0, Y: 0, Width: 1440, Height: 810, Layer: 1, Opacity: 1, Visible: true, PlaylistID: &IDs.MorningAnnouncements},
		layouts.Placement{ID: uuid.NewSHA1(IDs.HallwaySplit, []byte("sidebar")), Type: "primitive", Name: "School spirit", X: 1440, Y: 0, Width: 480, Height: 1080, Layer: 2, Opacity: 1, Visible: true,
			Primitive: &layouts.Primitive{Kind: "text", Text: "96", FontSize: 180, FontWeight: 700, TextAlign: "center", VerticalAlign: "middle", Color: "#F7F0E2", BackgroundColor: "#70283E"}},
		layouts.Placement{ID: uuid.NewSHA1(IDs.HallwaySplit, []byte("footer")), Type: "primitive", Name: "Campus footer", X: 0, Y: 810, Width: 1440, Height: 270, Layer: 3, Opacity: 1, Visible: true,
			Primitive: &layouts.Primitive{Kind: "text", Text: "NINETY SIX  /  WILDCAT DAILY", FontSize: 56, FontWeight: 700, TextAlign: "center", VerticalAlign: "middle", Color: "#43202B", BackgroundColor: "#C9A34C"}},
	); err != nil {
		return err
	}
	if err := b.assignGroup(IDs.HallwayDisplays, nil, &IDs.HallwaySplit); err != nil {
		return err
	}
	if err := b.assignGroup(IDs.CafeteriaDisplays, &IDs.LunchRotation, nil); err != nil {
		return err
	}
	if err := b.assignGroup(IDs.Libraries, &IDs.GeneralInformation, nil); err != nil {
		return err
	}
	for _, schedule := range []struct {
		id uuid.UUID
		input scheduling.Input
	}{
		{IDs.LunchService, scheduling.Input{Name: "Lunch Service", PlaylistID: IDs.LunchRotation, Type: scheduling.Weekly, Timezone: showcaseTimezone, Priority: 50, Enabled: true, DailyStart: ptr("10:30"), DailyEnd: ptr("13:30"), DaysOfWeek: []int{1, 2, 3, 4, 5}, Targets: []scheduling.Target{{Type: "group", ID: IDs.CafeteriaDisplays}}}},
		{IDs.MorningBroadcast, scheduling.Input{Name: "Morning Announcements", PlaylistID: IDs.MorningAnnouncements, Type: scheduling.Weekly, Timezone: showcaseTimezone, Priority: 40, Enabled: true, DailyStart: ptr("07:15"), DailyEnd: ptr("08:15"), DaysOfWeek: []int{1, 2, 3, 4, 5}, Targets: []scheduling.Target{{Type: "group", ID: IDs.Libraries}}}},
		{IDs.FridayNightLights, scheduling.Input{Name: "Friday Night Lights", PlaylistID: IDs.Athletics, Type: scheduling.Weekly, Timezone: showcaseTimezone, Priority: 60, Enabled: true, DailyStart: ptr("15:00"), DailyEnd: ptr("22:00"), DaysOfWeek: []int{5}, Targets: []scheduling.Target{{Type: "group", ID: IDs.HallwayDisplays}}}},
	} {
		if err := b.schedule(schedule.id, schedule.input); err != nil {
			return err
		}
	}
	return nil
}
