package plugin

import (
	"context"
	"fmt"
	"time"
)

// Personal data rights (docs/adr/plugin-model-v3.md, section 13). Fields the
// host stores carry the personal marker and a retention period; the host
// purges them. A plugin that keeps personal data in its own tables declares
// a retention period here and implements PersonalDataHandler. A plugin that
// declares a subject lets an Owner export or erase the personal data of one
// person.

// PersonalDataDeclaration is the personalData member of a manifest.
type PersonalDataDeclaration struct {
	// Subject identifies one person, for example by an email address.
	Subject *PersonalSubject `json:"subject,omitempty"`
	// RetentionDays bounds the personal data in the plugin's own tables.
	// The host calls PurgeExpired daily with the time before which records
	// end. A plugin that declares it implements PersonalDataHandler.
	RetentionDays int `json:"retentionDays,omitempty"`
}

// PersonalSubject names how a person is found. Key is the key of a personal
// field in the plugin's moderation queues or feeds; the host matches a
// stored item or record whose value of that field equals the subject.
type PersonalSubject struct {
	Label string `json:"label"`
	Key   string `json:"key"`
}

// Personal data bounds.
const (
	MaxPersonalRetentionDays = 3650
	MaxPersonalSubjectLength = 254
	// PersonalDataHookTimeout bounds each PersonalDataHandler call.
	PersonalDataHookTimeout = 30 * time.Second
)

// PersonalDataHandler is implemented by a bundled plugin that declares
// personalData.retentionDays. The host calls PurgeExpired once a day and
// records the count. ExportSubject and EraseSubject serve an Owner's request
// for one subject; a plugin without a subject declaration returns nothing
// for them. Each call must be safe to repeat.
type PersonalDataHandler interface {
	PurgeExpired(ctx context.Context, before time.Time) (int, error)
	ExportSubject(ctx context.Context, subject string) (map[string]any, error)
	EraseSubject(ctx context.Context, subject string) (int, error)
}

func (m Manifest) validatePersonalData() error {
	declaration := m.PersonalData
	if declaration == nil {
		return nil
	}
	if declaration.RetentionDays < 0 || declaration.RetentionDays > MaxPersonalRetentionDays {
		return fmt.Errorf("personalData.retentionDays is from 1 to %d", MaxPersonalRetentionDays)
	}
	if declaration.Subject == nil {
		if declaration.RetentionDays == 0 {
			return fmt.Errorf("personalData declares neither a subject nor a retention period")
		}
		return nil
	}
	if err := bounded("personalData.subject.label", declaration.Subject.Label, 80); err != nil {
		return err
	}
	if !m.hasPersonalField(declaration.Subject.Key) && declaration.RetentionDays == 0 {
		return fmt.Errorf("personalData.subject.key %q is not a personal field of a moderation queue or feed, and the plugin keeps no personal data of its own", declaration.Subject.Key)
	}
	return nil
}

// hasPersonalField reports whether a moderation queue or feed declares a
// personal field with the key.
func (m Manifest) hasPersonalField(key string) bool {
	for _, queue := range m.Moderation {
		for _, field := range queue.Fields {
			if field.Key == key && field.Personal != nil {
				return true
			}
		}
	}
	for _, feed := range m.Feeds {
		for _, field := range feed.Fields {
			if field.Key == key && field.Personal != nil {
				return true
			}
		}
	}
	return false
}
