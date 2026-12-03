package scheduling

import (
	"context"
	"testing"
)

type organizationConfig map[string]any

func (o organizationConfig) OrganizationValues(context.Context) (map[string]any, error) {
	return o, nil
}

func TestPrefetchCeiling(t *testing.T) {
	for _, tc := range []struct {
		name   string
		values organizationConfig
		want   int
	}{
		{"unset", nil, 5},
		{"inherited", organizationConfig{"scheduling.prefetch_days": 14}, 5},
		{"saved before ceiling changed", organizationConfig{"scheduling.prefetch_days": float64(30)}, 5},
		{"lower override", organizationConfig{"scheduling.prefetch_days": 3}, 3},
	} {
		t.Run(tc.name, func(t *testing.T) {
			service := NewService(nil, nil, Limits{PrefetchDays: 5, ActivationGraceSeconds: 30, ClockSkewWarningSeconds: 300})
			service.SetOrganizationSettingsProvider(tc.values)
			prefetch, grace, clock, err := service.ConfigFor(context.Background())
			if err != nil || prefetch != tc.want || grace != 30 || clock != 300 {
				t.Fatalf("ConfigFor = %d, %d, %d, %v; want prefetch %d", prefetch, grace, clock, err, tc.want)
			}
		})
	}
}
