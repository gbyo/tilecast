package server

import (
	"context"
	"fmt"
	"time"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// The sample week of a church that does not exist, for a list with "Show
// sample ..." on and for Demo Mode. It never reads Planning Center.

type sampleEvent struct {
	weekday             time.Weekday
	hour, minute, hours int
	title, location     string
	category, about     string
}

var sampleWeek = []sampleEvent{
	{time.Sunday, 9, 0, 1, "Worship service", "Sanctuary", "Worship", "Everyone is welcome. Children's church starts after the first song."},
	{time.Sunday, 10, 15, 1, "Coffee hour", "Fellowship Hall", "Community", "Meet the staff and find a group."},
	{time.Tuesday, 18, 30, 2, "Food pantry", "West entrance", "Outreach", "Volunteers can come at 6:00 PM."},
	{time.Wednesday, 18, 0, 2, "Student ministry night", "Student Center", "Youth", "Grades 6 to 12. Dinner is included."},
	{time.Thursday, 10, 0, 1, "Women's Bible study", "Room 204", "Groups", "New members can join any week."},
	{time.Saturday, 9, 0, 3, "Serve Saturday", "Main lobby", "Outreach", "Wear clothes that can get dirty."},
}

func sampleZone(name string) *time.Location {
	if zone, err := time.LoadLocation(name); err == nil {
		return zone
	}
	return time.UTC
}

func (event sampleEvent) next(now time.Time) (time.Time, time.Time) {
	days := (int(event.weekday) - int(now.Weekday()) + 7) % 7
	at := func(days int) time.Time {
		return time.Date(now.Year(), now.Month(), now.Day()+days, event.hour, event.minute, 0, 0, now.Location())
	}
	length := time.Duration(event.hours) * time.Hour
	if at(days).Add(length).Before(now) {
		days += 7
	}
	return at(days), at(days).Add(length)
}

func sampleEvents(now time.Time) []plugin.FeedRecord {
	records := []plugin.FeedRecord{}
	for index, event := range sampleWeek {
		start, end := event.next(now)
		records = append(records, plugin.FeedRecord{ID: fmt.Sprintf("sample-%d", index+1), Values: map[string]any{
			"title": event.title, "start": stamp(start), "end": stamp(end), "allDay": false, "location": event.location,
			"description": event.about, "category": event.category}})
	}
	return records
}

func sampleServices(now time.Time) []plugin.FeedRecord {
	records := []plugin.FeedRecord{}
	for index, service := range []struct {
		sampleEvent
		name string
	}{
		{sampleEvent{weekday: time.Sunday, hour: 9, hours: 1}, "First service"},
		{sampleEvent{weekday: time.Sunday, hour: 11, hours: 1}, "Second service"},
	} {
		start, end := service.next(now)
		records = append(records, plugin.FeedRecord{ID: fmt.Sprintf("sample-%d", index+1), Values: map[string]any{
			"title": "A place at the table", "start": stamp(start), "end": stamp(end), "serviceType": "Sunday Morning",
			"series": "Room for everyone", "name": service.name}})
	}
	return records
}

// DemoInstances adds one list of each kind. Demo Mode never signs in to
// Planning Center.
func (p *Plugin) DemoInstances(context.Context, plugin.Demo) ([]plugin.DemoInstance, error) {
	return []plugin.DemoInstance{
		{Kind: KindCalendar, Name: "Church events", Enabled: true, Configuration: map[string]any{"sample": true, "daysAhead": 30, "publicOnly": true, "tags": []any{}}},
		{Kind: KindServices, Name: "Sunday services", Enabled: true, Configuration: map[string]any{"sample": true, "daysAhead": 14, "serviceTypes": []any{}}},
	}, nil
}
