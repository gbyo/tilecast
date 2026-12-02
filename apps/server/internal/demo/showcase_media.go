package demo

import (
	"embed"
	"fmt"

	"github.com/google/uuid"
)

// showcaseImages are the designed signage and photographs of the Ninety Six
// showcase, rendered from showcase/source by render.mjs. Their provenance is
// in showcase/source/CREDITS.md.
//
//go:embed showcase/*.jpg
var showcaseImages embed.FS

// Showcase names the records only the ninety-six scenario seeds. They use
// counters above the kitchen-sink range of each kind, so the two scenarios
// never share an ID with a different meaning.
var Showcase = struct {
	FoodService, MediaSpecialist, AthleticDirector uuid.UUID

	CafeteriaMenu, MediaCenter, MiddleSchoolDaily, FrontOfficeRotation, CommunityEvents, Homecoming uuid.UUID

	FrontOfficeWelcome, GameNight uuid.UUID

	WinterConcertPromotion, HomecomingWeek, EveningEvents, LibraryHours uuid.UUID

	SeasonOfGiving uuid.UUID

	TagCafeteria, TagStudentLife, TagCommunity, TagPhotography uuid.UUID
}{
	FoodService: fixedID(kindUser, 0x101), MediaSpecialist: fixedID(kindUser, 0x102), AthleticDirector: fixedID(kindUser, 0x103),

	CafeteriaMenu: fixedID(kindPlaylist, 0x101), MediaCenter: fixedID(kindPlaylist, 0x102), MiddleSchoolDaily: fixedID(kindPlaylist, 0x103),
	FrontOfficeRotation: fixedID(kindPlaylist, 0x104), CommunityEvents: fixedID(kindPlaylist, 0x105), Homecoming: fixedID(kindPlaylist, 0x106),

	FrontOfficeWelcome: fixedID(kindLayout, 0x101), GameNight: fixedID(kindLayout, 0x102),

	WinterConcertPromotion: fixedID(kindSchedule, 0x101), HomecomingWeek: fixedID(kindSchedule, 0x102),
	EveningEvents: fixedID(kindSchedule, 0x103), LibraryHours: fixedID(kindSchedule, 0x104),

	SeasonOfGiving: fixedID(kindCampaign, 0x101),

	TagCafeteria: fixedID(kindTag, 0x101), TagStudentLife: fixedID(kindTag, 0x102), TagCommunity: fixedID(kindTag, 0x103), TagPhotography: fixedID(kindTag, 0x104),
}

// showcaseMedia is one embedded image and how the library names it.
type showcaseMedia struct {
	ID          uuid.UUID
	File        string
	Name        string
	Description string
	Tags        []uuid.UUID
	Author      uuid.UUID
}

// ShowcaseMediaID returns the fixed asset ID of a showcase image by its file
// stem, for browser tests and recordings.
func ShowcaseMediaID(stem string) uuid.UUID {
	for _, item := range showcaseLibrary() {
		if item.File == stem {
			return item.ID
		}
	}
	return uuid.Nil
}

func showcaseAsset(n int) uuid.UUID { return fixedID(kindAsset, 0x100+n) }

// showcaseLibrary is the media library in upload order. Photograph credits
// repeat CREDITS.md so the attribution travels with each asset.
func showcaseLibrary() []showcaseMedia {
	announcements, athletics, library := IDs.TagAnnouncements, IDs.TagAthletics, IDs.TagLibrary
	cafeteria, life, community, photos := Showcase.TagCafeteria, Showcase.TagStudentLife, Showcase.TagCommunity, Showcase.TagPhotography
	food, media, coach := Showcase.FoodService, Showcase.MediaSpecialist, Showcase.AthleticDirector
	return []showcaseMedia{
		{showcaseAsset(1), "wildcat-daily", "Wildcat Daily", "Morning announcements for the high school. Photo: National Park Service, public domain.", []uuid.UUID{announcements}, uuid.Nil},
		{showcaseAsset(2), "this-week", "This Week at Ninety Six", "Campus events for the week.", []uuid.UUID{announcements}, uuid.Nil},
		{showcaseAsset(3), "spirit-week", "Homecoming Spirit Week", "Daily dress-up themes for homecoming week.", []uuid.UUID{announcements, life}, uuid.Nil},
		{showcaseAsset(4), "friday-night-lights", "Friday Night Lights", "Home football promotion. Photo: JonRidinger, CC BY 3.0.", []uuid.UUID{athletics}, coach},
		{showcaseAsset(5), "tip-off", "Basketball Home Opener", "Basketball season tip-off. Photo: Håkan Dahlström, CC BY 2.0.", []uuid.UUID{athletics}, coach},
		{showcaseAsset(6), "lunch-today", "Today's Lunch", "Daily menu board. Photo: U.S. Department of Agriculture, public domain.", []uuid.UUID{cafeteria}, food},
		{showcaseAsset(7), "taco-tuesday", "Taco Tuesday", "Weekly menu feature. Photo: City Foodsters, CC BY 2.0.", []uuid.UUID{cafeteria}, food},
		{showcaseAsset(8), "pizza-friday", "Pizza Friday", "Weekly menu feature. Photo: Renee Comet, public domain.", []uuid.UUID{cafeteria}, food},
		{showcaseAsset(9), "fresh-picks", "Fresh Picks", "Fruit bar reminder. Photo: George Chernilevsky, public domain.", []uuid.UUID{cafeteria}, food},
		{showcaseAsset(10), "library-reads", "Find Your Next Great Read", "Media center hours and new arrivals. Photo: CCAC North Library, CC BY 2.0.", []uuid.UUID{library}, media},
		{showcaseAsset(11), "library-portrait", "Media Center (Portrait)", "Portrait version for tall displays. Photo: CCAC North Library, CC BY 2.0.", []uuid.UUID{library}, media},
		{showcaseAsset(12), "band-concert", "Winter Concert", "Band and chorus concert. Photo: Eusebius, CC BY 3.0.", []uuid.UUID{life}, uuid.Nil},
		{showcaseAsset(13), "get-involved", "Find Your People", "Club meeting times. Photo: Artsy Crafty, CC0.", []uuid.UUID{life}, uuid.Nil},
		{showcaseAsset(14), "science-night", "Middle School Science Night", "Family science night at the middle school.", []uuid.UUID{life}, uuid.Nil},
		{showcaseAsset(15), "community-night", "Harvest Family Night", "Community event. Photo: Bonnie Kittle, CC0.", []uuid.UUID{community}, uuid.Nil},
		{showcaseAsset(16), "toys-for-tots", "Toys for Tots Drive", "Collection drive scoreboard.", []uuid.UUID{community, announcements}, uuid.Nil},
		{showcaseAsset(17), "welcome-visitors", "Welcome, Visitors (Portrait)", "Front office check-in steps. Photo: National Park Service, public domain.", []uuid.UUID{announcements}, uuid.Nil},
		{showcaseAsset(18), "photo-bobcat", "Bobcat", "Photo: National Park Service, public domain.", []uuid.UUID{photos}, uuid.Nil},
		{showcaseAsset(19), "photo-stadium-night", "Stadium Under the Lights", "Photo: JonRidinger, CC BY 3.0.", []uuid.UUID{photos, athletics}, coach},
		{showcaseAsset(20), "photo-basketball-net", "Basketball Net", "Photo: Håkan Dahlström, CC BY 2.0.", []uuid.UUID{photos, athletics}, coach},
		{showcaseAsset(21), "photo-pumpkin-patch", "Pumpkin Patch", "Photo: Bonnie Kittle, CC0.", []uuid.UUID{photos, community}, uuid.Nil},
		{showcaseAsset(22), "photo-birria-tacos", "Birria Tacos", "Photo: City Foodsters, CC BY 2.0.", []uuid.UUID{photos, cafeteria}, food},
		{showcaseAsset(23), "photo-colored-pencils", "Colored Pencils", "Photo: Artsy Crafty, CC0.", []uuid.UUID{photos, life}, uuid.Nil},
	}
}

// showcaseSlides prepares the library for upload.
func showcaseSlides() ([]slideAsset, error) {
	items := showcaseLibrary()
	assets := make([]slideAsset, 0, len(items))
	for _, item := range items {
		content, err := showcaseImages.ReadFile("showcase/" + item.File + ".jpg")
		if err != nil {
			return nil, fmt.Errorf("read showcase image %s: %w", item.File, err)
		}
		assets = append(assets, slideAsset{
			ID: item.ID, Name: item.Name, Description: item.Description, Author: item.Author,
			Image: content, ContentType: "image/jpeg", Slide: slide{Filename: item.File + ".jpg"},
		})
	}
	return assets, nil
}
