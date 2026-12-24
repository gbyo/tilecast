package server

import (
	"context"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// maxPublished is the most records one list publishes, the earliest first.
const maxPublished = 200

// matches reports whether a name is one the operator asked for. No names
// means everything.
func matches(names []string, name string) bool {
	return len(names) == 0 || slices.ContainsFunc(names, func(want string) bool {
		return strings.EqualFold(strings.TrimSpace(want), strings.TrimSpace(name))
	})
}

func clip(value string, limit int) string {
	value = strings.TrimSpace(value)
	if runes := []rune(value); len(runes) > limit {
		return strings.TrimSpace(string(runes[:limit-1])) + "…"
	}
	return value
}

func stamp(at time.Time) string { return at.UTC().Format(time.RFC3339) }

// readEvents reads Calendar's event instances that have not ended.
func readEvents(ctx context.Context, client fetcher, config Config, now time.Time) ([]plugin.FeedRecord, error) {
	until := now.AddDate(0, 0, config.DaysAhead)
	list, err := read(ctx, client, config.Connection, "/calendar/v2/event_instances", CalendarVersion, url.Values{
		"filter": {"not_canceled"}, "order": {"starts_at"}, "include": {"event,tags"},
		"where[ends_at][gte]": {stamp(now)}, "where[starts_at][lte]": {stamp(until)},
	})
	if err != nil {
		return nil, err
	}
	return eventRecords(list, config, now), nil
}

func eventRecords(list document, config Config, now time.Time) []plugin.FeedRecord {
	records := []plugin.FeedRecord{}
	for _, instance := range list.Data {
		var event resource
		for _, reference := range instance.Relationships["event"] {
			event = list.Included[reference]
		}
		// An instance whose event did not arrive counts as internal.
		if event.Attributes.ApprovalStatus == "R" || event.Attributes.ApprovalStatus == "P" || (config.PublicOnly && !event.Attributes.ChurchCenter) {
			continue
		}
		category := ""
		tagged := len(config.Tags) == 0
		for _, reference := range instance.Relationships["tags"] {
			if name := list.Included[reference].Attributes.Name; name != "" && matches(config.Tags, name) {
				category, tagged = name, true
				break
			}
		}
		// The published times are the ones people see; the others can include
		// setup.
		start, end, ok := span(instance.Attributes.PublishedStarts, instance.Attributes.PublishedEnds)
		if !ok {
			start, end, ok = span(instance.Attributes.StartsAt, instance.Attributes.EndsAt)
		}
		title := instance.Attributes.Name
		if title == "" {
			title = event.Attributes.Name
		}
		if !tagged || !ok || end.Before(now) || strings.TrimSpace(title) == "" {
			continue
		}
		values := map[string]any{"title": clip(title, 200), "start": stamp(start), "end": stamp(end), "allDay": instance.Attributes.AllDay,
			"location": clip(instance.Attributes.Location, 200), "description": clip(event.Attributes.Summary, 500), "category": clip(category, 80)}
		if link := instance.Attributes.ChurchCenterURL; strings.HasPrefix(link, "https://") && len(link) <= 2048 {
			values["link"] = link
		}
		records = append(records, plugin.FeedRecord{ID: instance.ID, Values: values})
		if len(records) == maxPublished {
			break
		}
	}
	return records
}

// readServices reads the service times of the plans ahead.
func readServices(ctx context.Context, client fetcher, config Config, now time.Time) ([]plugin.FeedRecord, error) {
	types, err := read(ctx, client, config.Connection, "/services/v2/service_types", ServicesVersion, url.Values{"order": {"sequence"}})
	if err != nil {
		return nil, err
	}
	type service struct {
		start  time.Time
		record plugin.FeedRecord
	}
	services := []service{}
	until, count := now.AddDate(0, 0, config.DaysAhead), 0
	for _, serviceType := range types.Data {
		if serviceType.Attributes.ArchivedAt != "" || serviceType.Attributes.DeletedAt != "" || !matches(config.ServiceTypes, serviceType.Attributes.Name) {
			continue
		}
		if count++; count > maxServiceTypes {
			break
		}
		// "future" leaves out a plan that is under way, so the read starts a
		// day back and the times decide.
		plans, err := read(ctx, client, config.Connection, "/services/v2/service_types/"+url.PathEscape(serviceType.ID)+"/plans", ServicesVersion, url.Values{
			"filter": {"after"}, "after": {now.AddDate(0, 0, -1).UTC().Format(time.DateOnly)}, "order": {"sort_date"}, "include": {"plan_times"},
		})
		if err != nil {
			return nil, err
		}
		for _, plan := range plans.Data {
			for _, reference := range plan.Relationships["plan_times"] {
				at := plans.Included[reference]
				start, end, ok := span(at.Attributes.StartsAt, at.Attributes.EndsAt)
				if at.Attributes.TimeType != "service" || !ok || end.Before(now) || start.After(until) {
					continue
				}
				title := plan.Attributes.Title
				if title == "" {
					title = plan.Attributes.SeriesTitle
				}
				if title == "" {
					title = serviceType.Attributes.Name
				}
				services = append(services, service{start, plugin.FeedRecord{ID: at.ID, Values: map[string]any{
					"title": clip(title, 200), "start": stamp(start), "end": stamp(end), "serviceType": clip(serviceType.Attributes.Name, 120),
					"series": clip(plan.Attributes.SeriesTitle, 200), "name": clip(at.Attributes.Name, 120)}}})
			}
		}
	}
	slices.SortStableFunc(services, func(a, b service) int { return a.start.Compare(b.start) })
	records := []plugin.FeedRecord{}
	for _, service := range services[:min(len(services), maxPublished)] {
		records = append(records, service.record)
	}
	return records, nil
}
