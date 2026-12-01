package demo

import (
	_ "embed"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/approvals"
	"github.com/tilecast/tilecast/apps/server/internal/campaigns"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/layouts"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// ScenarioNinetySix is a fictional, healthy school installation inspired by
// Ninety Six, South Carolina, where Tilecast began. It exists for product
// demonstrations, documentation, and the homepage tour. The kitchen-sink
// scenario remains the regression fixture for failure states; nothing here
// replaces it.
const ScenarioNinetySix = "ninety-six"

const (
	showcaseTimezone     = "America/New_York"
	showcaseOrganization = "Ninety Six Sample District"
)

//go:embed showcase/source/fonts/Oswald-Variable.ttf
var oswaldFont []byte

//go:embed showcase/source/fonts/Fraunces-Variable.ttf
var frauncesFont []byte

func init() {
	register(Scenario{
		Name: ScenarioNinetySix, Description: "A healthy Wildcat school district with nine Tilecast Edge screens, designed signage, and Eastern time schedules.",
		organization: showcaseOrganization, seed: seedShowcase, screens: showcaseScreens,
	})
}

// showcaseScreens is an established Edge fleet. Every screen holds a live
// socket and runs the same qualified Edge profile; the hostnames and kernel
// patch levels differ the way a fleet updated over time does.
func showcaseScreens() []ScreenSpec {
	hs, ms, stadium := &IDs.HighSchool, &IDs.MiddleSchool, &IDs.AthleticComplex
	edge := func(hostname, kernel string) Device {
		device := edgeDevice(hostname, kernel)
		device.Timezone = showcaseTimezone
		return device
	}
	current, previous := "6.12.57+deb13-amd64", "6.12.48+deb13-amd64"
	screens := []ScreenSpec{
		{ID: IDs.MainHallway, Name: "High School — Main Hallway", LocationID: hs, RoomName: "Main hallway", Description: "Above the trophy case at the main entrance.", Device: edge("hs-main-hallway", current)},
		{ID: IDs.Library, Name: "High School — Library", LocationID: hs, RoomName: "Media center", RoomNumber: "104", Description: "Beside the circulation desk.", Device: edge("hs-library", current)},
		{ID: IDs.FrontOffice, Name: "High School — Front Office", LocationID: hs, RoomName: "Front office", Description: "Facing the visitor check-in window.", Device: edge("hs-front-office", current)},
		{ID: IDs.CafeteriaEast, Name: "High School — Cafeteria Left", LocationID: hs, RoomName: "Cafeteria", Description: "Above the left serving line.", Device: edge("hs-cafe-left", previous)},
		{ID: IDs.CafeteriaWest, Name: "High School — Cafeteria Right", LocationID: hs, RoomName: "Cafeteria", Description: "Above the right serving line.", Device: edge("hs-cafe-right", previous)},
		{ID: IDs.GymLobby, Name: "High School — Gym Lobby", LocationID: hs, RoomName: "Gym lobby", Description: "Opposite the ticket table.", Device: edge("hs-gym-lobby", current)},
		{ID: IDs.MiddleSchoolHallway, Name: "Middle School — Main Hallway", LocationID: ms, RoomName: "Main hallway", Description: "At the sixth-grade wing.", Device: edge("ms-main-hallway", previous)},
		{ID: IDs.MiddleSchoolCafeteria, Name: "Middle School — Cafeteria", LocationID: ms, RoomName: "Cafeteria", Description: "Above the serving line.", Device: edge("ms-cafeteria", previous)},
		{ID: IDs.StadiumConcourse, Name: "Wildcat Stadium — Concessions", LocationID: stadium, RoomName: "Concession stand", Description: "Under the home bleachers.", Device: edge("stadium-concessions", current)},
	}
	for i := range screens {
		screens[i].State = StateOnline
		screens[i].Showcase = true
	}
	return screens
}

func seedShowcase(b *builder) error {
	// The seed date anchors every dated record, so the showcase stays
	// current whenever it is reset.
	today := time.Now().In(mustLocation(showcaseTimezone))
	steps := []func(*builder) error{
		seedShowcaseSettings,
		seedShowcasePeople,
		seedShowcaseLocations,
		seedShowcaseFleet,
		seedShowcaseLibrary,
		seedShowcasePresentations,
		seedShowcaseAssignments,
		func(b *builder) error { return seedShowcaseSchedules(b, today) },
		func(b *builder) error { return seedShowcaseCampaign(b, today) },
		func(b *builder) error {
			return b.svc.Plugins.SeedDemo(b.ctx, plugin.Demo{
				Scenario: ScenarioNinetySix, OwnerID: b.owner, Timezone: showcaseTimezone,
				Locations: map[string]uuid.UUID{"high_school": IDs.HighSchool, "middle_school": IDs.MiddleSchool},
			})
		},
		// Last, once schedules and assignments exist, so the plan the
		// expectations come from is the one the players replay.
		func(b *builder) error {
			screens := []uuid.UUID{}
			for _, player := range b.players {
				if player.History {
					screens = append(screens, player.ScreenID)
				}
			}
			return backfillExpectedPlayback(b.ctx, b.svc.DB, b.svc.Planner, screens, time.Now())
		},
	}
	for _, step := range steps {
		if err := step(b); err != nil {
			return err
		}
	}
	return nil
}

func seedShowcaseSettings(b *builder) error {
	return b.organizationSettings(map[string]any{
		"organization.short_name":      "Ninety Six",
		"organization.timezone":        showcaseTimezone,
		"organization.support_name":    "District Technology Office",
		"organization.support_email":   "technology@example.org",
		"organization.support_message": "Call extension 2096 for help with a display.",
	})
}

func seedShowcasePeople(b *builder) error {
	if err := seedPeople(b); err != nil {
		return err
	}
	for _, person := range []struct {
		id                   uuid.UUID
		name, username, role string
	}{
		{Showcase.FoodService, "Rosa Jimenez", "rosa.jimenez", "editor"},
		{Showcase.MediaSpecialist, "Lauren Mills", "lauren.mills", "editor"},
		{Showcase.AthleticDirector, "Andre Coleman", "andre.coleman", "editor"},
	} {
		if err := b.user(person.id, person.name, person.username, person.role); err != nil {
			return err
		}
	}
	return nil
}

func seedShowcaseLocations(b *builder) error {
	for _, location := range []struct {
		id   uuid.UUID
		name string
	}{
		{IDs.HighSchool, "Ninety Six High School"},
		{IDs.MiddleSchool, "Ninety Six Middle School"},
		{IDs.AthleticComplex, "Wildcat Stadium"},
	} {
		if err := b.location(location.id, devices.LocationInput{Name: location.name, City: "Ninety Six", State: "SC", PostalCode: "29666", Country: "United States"}); err != nil {
			return err
		}
	}
	return nil
}

func seedShowcaseFleet(b *builder) error {
	for _, screen := range showcaseScreens() {
		if err := b.screen(screen); err != nil {
			return err
		}
	}
	groups := []struct {
		id          uuid.UUID
		name, about string
		screens     []uuid.UUID
	}{
		// A Display Group shares one presentation, so only screens that always
		// show the same content are grouped. The hallway, library, and front
		// office screens are assigned and scheduled individually.
		{IDs.CafeteriaDisplays, "Cafeterias", "Menu boards in both cafeterias.", []uuid.UUID{IDs.CafeteriaEast, IDs.CafeteriaWest, IDs.MiddleSchoolCafeteria}},
		{IDs.AthleticsDisplays, "Athletics", "Gym lobby and stadium screens.", []uuid.UUID{IDs.GymLobby, IDs.StadiumConcourse}},
	}
	for _, group := range groups {
		if err := b.group(group.id, group.name, group.about, group.screens...); err != nil {
			return err
		}
	}
	return nil
}

func seedShowcaseLibrary(b *builder) error {
	for _, tag := range []struct {
		id          uuid.UUID
		name, color string
	}{
		{IDs.TagAnnouncements, "Announcements", "#6B1D33"},
		{IDs.TagAthletics, "Athletics", "#B8860B"},
		{Showcase.TagCafeteria, "Cafeteria", "#1F4A3C"},
		{IDs.TagLibrary, "Library", "#1D2B40"},
		{Showcase.TagStudentLife, "Student Life", "#C2412B"},
		{Showcase.TagCommunity, "Community", "#E0672F"},
		{Showcase.TagPhotography, "Photography", "#5F6B7A"},
	} {
		if err := b.tag(tag.id, tag.name, tag.color); err != nil {
			return err
		}
	}
	slides, err := showcaseSlides()
	if err != nil {
		return err
	}
	if err = b.slides(slides...); err != nil {
		return err
	}
	tagged := map[uuid.UUID][]uuid.UUID{}
	order := []uuid.UUID{}
	for _, item := range showcaseLibrary() {
		for _, tag := range item.Tags {
			if _, seen := tagged[tag]; !seen {
				order = append(order, tag)
			}
			tagged[tag] = append(tagged[tag], item.ID)
		}
	}
	for _, tag := range order {
		if err = b.tagAssets(tag, tagged[tag]...); err != nil {
			return err
		}
	}
	// The display faces the showcase Layouts use, in the organization font
	// library exactly as an administrator would upload them.
	for _, face := range []struct {
		name string
		data []byte
	}{{"Oswald-Variable.ttf", oswaldFont}, {"Fraunces-Variable.ttf", frauncesFont}} {
		if _, err = b.svc.Fonts.Upload(b.ctx, b.owner, face.name, face.data, true); err != nil {
			return fmt.Errorf("upload font %s: %w", face.name, err)
		}
	}
	return nil
}

// showcaseFont returns the library family ID of an uploaded display face.
func (b *builder) showcaseFont(family string) (*uuid.UUID, error) {
	families, err := b.svc.Fonts.List(b.ctx)
	if err != nil {
		return nil, err
	}
	for _, candidate := range families {
		if candidate.Family == family {
			id := candidate.ID
			return &id, nil
		}
	}
	return nil, fmt.Errorf("font family %q was not uploaded", family)
}

func seedShowcasePresentations(b *builder) error {
	item := func(stem string, seconds int) playlistItem {
		return playlistItem{Asset: ShowcaseMediaID(stem), Duration: time.Duration(seconds) * time.Second}
	}
	oswald, err := b.showcaseFont("Oswald")
	if err != nil {
		return err
	}
	fraunces, err := b.showcaseFont("Fraunces")
	if err != nil {
		return err
	}
	// Layout zones show these playlists, so they are published first.
	for _, playlist := range []struct {
		id                uuid.UUID
		name, description string
		items             []playlistItem
	}{
		{IDs.MorningAnnouncements, "Wildcat Daily", "Morning announcements and the week ahead.", []playlistItem{
			item("wildcat-daily", 15), item("this-week", 12), item("spirit-week", 10), item("get-involved", 10), item("band-concert", 10), item("toys-for-tots", 10)}},
		{Showcase.FrontOfficeRotation, "Front Office Highlights", "What visitors should know this week.", []playlistItem{
			item("this-week", 12), item("toys-for-tots", 10), item("band-concert", 10), item("community-night", 10), item("tip-off", 10)}},
	} {
		if err = b.playlist(playlist.id, playlist.name, playlist.description, true, playlist.items...); err != nil {
			return err
		}
	}
	text := func(id uuid.UUID, key, name string, x, y, w, h float64, layer int, primitive layouts.Primitive) layouts.Placement {
		primitive.Kind = "text"
		return layouts.Placement{ID: uuid.NewSHA1(id, []byte(key)), Type: "primitive", Name: name, X: x, Y: y, Width: w, Height: h, Layer: layer, Opacity: 1, Visible: true, Primitive: &primitive}
	}
	shape := func(id uuid.UUID, key, name string, x, y, w, h float64, layer int, fill string, opacity float64) layouts.Placement {
		return layouts.Placement{ID: uuid.NewSHA1(id, []byte(key)), Type: "primitive", Name: name, X: x, Y: y, Width: w, Height: h, Layer: layer, Opacity: opacity, Visible: true,
			Primitive: &layouts.Primitive{Kind: "rectangle", FillColor: fill}}
	}
	image := func(id uuid.UUID, key, name, stem string, x, y, w, h float64, layer int) layouts.Placement {
		asset := ShowcaseMediaID(stem)
		return layouts.Placement{ID: uuid.NewSHA1(id, []byte(key)), Type: "asset", Name: name, X: x, Y: y, Width: w, Height: h, Layer: layer, Opacity: 1, Visible: true, AssetID: &asset,
			Playback: &layouts.Playback{Fit: "cover"}}
	}
	zone := func(id uuid.UUID, key, name string, playlist uuid.UUID, x, y, w, h float64, layer int) layouts.Placement {
		return layouts.Placement{ID: uuid.NewSHA1(id, []byte(key)), Type: "playlistZone", Name: name, X: x, Y: y, Width: w, Height: h, Layer: layer, Opacity: 1, Visible: true, PlaylistID: &playlist}
	}
	hallway, office, game := IDs.HallwaySplit, Showcase.FrontOfficeWelcome, Showcase.GameNight
	if err = b.layout(hallway, "Wildcat Hallway", "Daily announcements with a school spirit sidebar.", "landscape", 1920, 1080, true,
		zone(hallway, "zone", "Daily announcements", IDs.MorningAnnouncements, 0, 0, 1440, 810, 1),
		shape(hallway, "sidebar", "Sidebar", 1440, 0, 480, 1080, 2, "#6B1D33", 1),
		image(hallway, "mascot", "Mascot photo", "photo-bobcat", 1440, 520, 480, 560, 3),
		text(hallway, "number", "Ninety Six", 1440, 70, 480, 260, 4, layouts.Primitive{Text: "96", FontID: oswald, FontFamily: "Inter", FontSize: 240, FontWeight: 700, TextAlign: "center", VerticalAlign: "middle", Color: "#E3B448"}),
		text(hallway, "pride", "Wildcat pride", 1440, 340, 480, 120, 5, layouts.Primitive{Text: "WILDCAT PRIDE", FontID: oswald, FontFamily: "Inter", FontSize: 54, FontWeight: 600, TextAlign: "center", VerticalAlign: "middle", Color: "#F7F0E3", LetterSpacing: 4}),
		shape(hallway, "footer", "Footer", 0, 810, 1440, 270, 6, "#E3B448", 1),
		text(hallway, "headline", "Footer headline", 80, 840, 1280, 110, 7, layouts.Primitive{Text: "Pep rally Friday at 2:30 in the main gym", FontFamily: "Inter", FontSize: 58, FontWeight: 700, VerticalAlign: "middle", Color: "#2A0A14"}),
		text(hallway, "detail", "Footer detail", 80, 950, 1280, 80, 8, layouts.Primitive{Text: "Wear maroon and gold. Bring your loudest voice.", FontFamily: "Inter", FontSize: 36, FontWeight: 500, VerticalAlign: "middle", Color: "#3D0D1C"}),
	); err != nil {
		return err
	}
	if err = b.layout(office, "Front Office Welcome", "Visitor check-in with a rotation of campus highlights.", "landscape", 1920, 1080, true,
		image(office, "welcome", "Welcome panel", "welcome-visitors", 0, 0, 608, 1080, 1),
		shape(office, "paper", "Background", 608, 0, 1312, 1080, 2, "#FBF7EF", 1),
		text(office, "title", "Welcome title", 680, 64, 1170, 110, 3, layouts.Primitive{Text: "Welcome to Ninety Six High School", FontID: fraunces, FontFamily: "Inter", FontSize: 66, FontWeight: 600, VerticalAlign: "middle", Color: "#6B1D33"}),
		text(office, "subtitle", "Check-in note", 680, 172, 1170, 60, 4, layouts.Primitive{Text: "Please check in at the front desk. Office hours are 7:30 AM to 4:00 PM.", FontFamily: "Inter", FontSize: 30, FontWeight: 500, VerticalAlign: "middle", Color: "#4B3A35"}),
		zone(office, "highlights", "Campus highlights", Showcase.FrontOfficeRotation, 680, 262, 1170, 658, 5),
		text(office, "footer", "Footer", 680, 950, 1170, 70, 6, layouts.Primitive{Text: "GO WILDCATS", FontID: oswald, FontFamily: "Inter", FontSize: 40, FontWeight: 600, VerticalAlign: "middle", Color: "#B8860B", LetterSpacing: 6}),
	); err != nil {
		return err
	}
	if err = b.layout(game, "Game Night", "Friday football promotion for the gym and stadium.", "landscape", 1920, 1080, true,
		image(game, "stadium", "Stadium photo", "photo-stadium-night", 0, 0, 1920, 1080, 1),
		shape(game, "shade", "Shade", 0, 0, 1180, 1080, 2, "#0A060A", 0.72),
		text(game, "kicker", "Kicker", 110, 120, 900, 50, 3, layouts.Primitive{Text: "WILDCAT FOOTBALL", FontFamily: "Inter", FontSize: 30, FontWeight: 700, Color: "#F2D78F", LetterSpacing: 6, VerticalAlign: "middle"}),
		text(game, "title", "Title", 110, 190, 1000, 360, 4, layouts.Primitive{Text: "FRIDAY NIGHT LIGHTS", FontID: oswald, FontFamily: "Inter", FontSize: 168, FontWeight: 700, Color: "#F7F0E3", LineHeight: 0.92, VerticalAlign: "top"}),
		shape(game, "rule", "Rule", 110, 600, 160, 8, 5, "#E3B448", 1),
		text(game, "matchup", "Matchup", 110, 640, 1000, 80, 6, layouts.Primitive{Text: "Wildcats vs. Ridgeline Hawks", FontFamily: "Inter", FontSize: 54, FontWeight: 600, Color: "#F7F0E3", VerticalAlign: "middle"}),
		text(game, "details", "Details", 110, 730, 1000, 70, 7, layouts.Primitive{Text: "Kickoff 7:30 PM · Wildcat Stadium", FontFamily: "Inter", FontSize: 40, FontWeight: 500, Color: "#E3B448", VerticalAlign: "middle"}),
	); err != nil {
		return err
	}
	gameNight := Showcase.GameNight
	for _, playlist := range []struct {
		id                uuid.UUID
		name, description string
		items             []playlistItem
	}{
		{Showcase.CafeteriaMenu, "Cafeteria Menu", "Today's lunch and weekly favorites.", []playlistItem{
			item("lunch-today", 15), item("taco-tuesday", 10), item("pizza-friday", 10), item("fresh-picks", 10)}},
		{Showcase.MediaCenter, "Media Center", "Library hours, new arrivals, and campus events.", []playlistItem{
			item("library-reads", 15), item("this-week", 12), item("get-involved", 10), item("band-concert", 10), item("toys-for-tots", 10)}},
		{IDs.Athletics, "Wildcat Athletics", "Game days and the basketball home opener.", []playlistItem{
			{Layout: &gameNight, Duration: 15 * time.Second}, item("tip-off", 12), item("spirit-week", 10), item("this-week", 10)}},
		{Showcase.MiddleSchoolDaily, "Middle School Daily", "Announcements for the middle school.", []playlistItem{
			item("science-night", 12), item("this-week", 12), item("get-involved", 10), item("fresh-picks", 10), item("community-night", 10)}},
		{Showcase.CommunityEvents, "Around Campus", "Community events and the toy drive.", []playlistItem{
			item("community-night", 12), item("toys-for-tots", 12), item("band-concert", 10), item("this-week", 10), item("get-involved", 10)}},
		{Showcase.Homecoming, "Homecoming", "Spirit week and homecoming games.", []playlistItem{
			item("spirit-week", 12), {Layout: &gameNight, Duration: 12 * time.Second}, item("tip-off", 10)}},
	} {
		if err = b.playlist(playlist.id, playlist.name, playlist.description, true, playlist.items...); err != nil {
			return err
		}
	}
	return nil
}

func seedShowcaseAssignments(b *builder) error {
	if err := b.assignGroup(IDs.CafeteriaDisplays, &Showcase.CommunityEvents, nil); err != nil {
		return err
	}
	if err := b.assignGroup(IDs.AthleticsDisplays, &IDs.Athletics, nil); err != nil {
		return err
	}
	if err := b.assignScreen(IDs.MainHallway, nil, &IDs.HallwaySplit); err != nil {
		return err
	}
	if err := b.assignScreen(IDs.MiddleSchoolHallway, &Showcase.MiddleSchoolDaily, nil); err != nil {
		return err
	}
	if err := b.assignScreen(IDs.Library, &Showcase.MediaCenter, nil); err != nil {
		return err
	}
	return b.assignScreen(IDs.FrontOffice, nil, &Showcase.FrontOfficeWelcome)
}

// showcaseHomecomingOffset is how many days after the seed date homecoming
// week starts: the second Monday ahead, so it is always upcoming.
func showcaseHomecomingOffset(today time.Time) int {
	return 7 + (8-int(today.Weekday()))%7
}

func seedShowcaseSchedules(b *builder, today time.Time) error {
	weekdays := []int{1, 2, 3, 4, 5}
	date := func(days int) *string { return ptr(today.AddDate(0, 0, days).Format("2006-01-02")) }
	group := func(id uuid.UUID) scheduling.Target { return scheduling.Target{Type: "group", ID: id} }
	screen := func(id uuid.UUID) scheduling.Target { return scheduling.Target{Type: "screen", ID: id} }
	targets := func(values ...scheduling.Target) []scheduling.Target { return values }
	homecoming := showcaseHomecomingOffset(today)
	for _, schedule := range []struct {
		id    uuid.UUID
		input scheduling.Input
	}{
		{IDs.MorningBroadcast, scheduling.Input{Name: "Morning Announcements", Description: "Wildcat Daily before first period.", PlaylistID: IDs.MorningAnnouncements,
			Type: scheduling.Weekly, Timezone: showcaseTimezone, Priority: 40, Enabled: true, DailyStart: ptr("07:00"), DailyEnd: ptr("08:15"), DaysOfWeek: weekdays,
			Targets: targets(screen(IDs.MainHallway), screen(IDs.Library), screen(IDs.FrontOffice))}},
		{IDs.LunchService, scheduling.Input{Name: "Lunch Service", Description: "Menu boards through every lunch period.", PlaylistID: Showcase.CafeteriaMenu,
			Type: scheduling.Weekly, Timezone: showcaseTimezone, Priority: 50, Enabled: true, DailyStart: ptr("10:45"), DailyEnd: ptr("13:15"), DaysOfWeek: weekdays,
			Targets: targets(group(IDs.CafeteriaDisplays))}},
		{IDs.FridayNightLights, scheduling.Input{Name: "Friday Night Lights", Description: "Game-day promotion from the final bell to the end of the game.", PlaylistID: IDs.Athletics,
			Type: scheduling.Weekly, Timezone: showcaseTimezone, Priority: 60, Enabled: true, DailyStart: ptr("14:30"), DailyEnd: ptr("22:30"), DaysOfWeek: []int{5},
			Targets: targets(group(IDs.AthleticsDisplays), screen(IDs.MainHallway))}},
		{Showcase.EveningEvents, scheduling.Input{Name: "Evening Community Events", Description: "Community events after the school day.", PlaylistID: Showcase.CommunityEvents,
			Type: scheduling.Weekly, Timezone: showcaseTimezone, Priority: 30, Enabled: true, DailyStart: ptr("16:00"), DailyEnd: ptr("21:00"), DaysOfWeek: []int{0, 1, 2, 3, 4, 5, 6},
			Targets: targets(screen(IDs.Library), screen(IDs.FrontOffice))}},
		{Showcase.HomecomingWeek, scheduling.Input{Name: "Homecoming Week", Description: "Spirit week takes over the hallways and athletics screens.", PlaylistID: Showcase.Homecoming,
			Type: scheduling.Weekly, Timezone: showcaseTimezone, Priority: 70, Enabled: true, StartDate: date(homecoming), EndDate: date(homecoming + 4),
			DailyStart: ptr("07:00"), DailyEnd: ptr("17:00"), DaysOfWeek: weekdays, Targets: targets(group(IDs.AthleticsDisplays), screen(IDs.MainHallway), screen(IDs.MiddleSchoolHallway))}},
	} {
		if err := b.schedule(schedule.id, schedule.input); err != nil {
			return err
		}
	}
	return nil
}

// seedShowcaseCampaign publishes the toy drive as a campaign that began a
// few days before the seed date and runs through the following weeks.
func seedShowcaseCampaign(b *builder, today time.Time) error {
	start, end := today.AddDate(0, 0, -4).Format("2006-01-02"), today.AddDate(0, 0, 18).Format("2006-01-02")
	id := Showcase.SeasonOfGiving
	if err := b.campaign(id, "Season of Giving", "The Toys for Tots collection drive in the cafeterias and the front office.", func(draft *campaigns.Snapshot) {
		draft.Timezone = showcaseTimezone
		draft.Destinations = []campaigns.Destination{{Type: "group", ID: IDs.CafeteriaDisplays}, {Type: "screen", ID: IDs.FrontOffice}}
		draft.Blocks = []campaigns.Block{{
			ID: uuid.NewSHA1(id, []byte("toy-drive")), Name: "Toy drive reminders", ContentType: "playlist", ContentID: Showcase.CommunityEvents,
			Priority: 35, Type: string(scheduling.Weekly), Timezone: showcaseTimezone, StartDate: &start, EndDate: &end,
			DailyStart: ptr("13:15"), DailyEnd: ptr("16:00"), DaysOfWeek: []int{1, 2, 3, 4, 5}, Enabled: true,
		}}
	}); err != nil {
		return err
	}
	campaign, err := b.svc.Campaigns.Get(b.ctx, id)
	if err != nil {
		return err
	}
	if _, err = b.svc.Approvals.SubmitAndPublish(b.ctx, b.owner, ownerAuthority(), approvals.TypeCampaign, id, campaign.DraftRevision); err != nil {
		return fmt.Errorf("publish campaign: %w", err)
	}
	return nil
}
