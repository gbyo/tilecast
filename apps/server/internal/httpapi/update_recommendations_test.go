package httpapi

import (
	"testing"

	"github.com/google/uuid"
)

func TestRecommendUpdate(t *testing.T) {
	old, newer := int64(1000), int64(4000)
	sdk, minimum := 23, 30
	match, wrong, bridge := uuid.New(), uuid.New(), uuid.New()
	edge := recommendedRelease{match, deploymentRelease{family: "edge", architecture: "x86_64", versionCode: 3000}}
	arm := recommendedRelease{wrong, deploymentRelease{family: "edge", architecture: "aarch64", versionCode: 4000}}
	android := recommendedRelease{match, deploymentRelease{family: "android", versionCode: 3000, minimumSDK: &minimum}}
	androidBridge := recommendedRelease{bridge, deploymentRelease{family: "android", versionCode: 2000, minimumSDK: &sdk}}
	for _, tc := range []struct {
		name     string
		target   resolvedUpdateTarget
		releases []recommendedRelease
		status   string
		id       uuid.UUID
	}{
		{"match architecture even offline", resolvedUpdateTarget{Family: "edge", Architecture: "x86_64", Current: &old}, []recommendedRelease{arm, edge}, "available", match},
		{"never downgrade", resolvedUpdateTarget{Family: "edge", Architecture: "x86_64", Current: &newer}, []recommendedRelease{arm, edge}, "current", uuid.Nil},
		{"unknown version", resolvedUpdateTarget{Family: "edge", Architecture: "x86_64"}, []recommendedRelease{edge}, "unknown", uuid.Nil},
		{"unknown architecture", resolvedUpdateTarget{Family: "edge", Current: &old}, []recommendedRelease{edge}, "unavailable", uuid.Nil},
		{"compatible older SDK build", resolvedUpdateTarget{Family: "android", Current: &old, sdk: &sdk}, []recommendedRelease{android, androidBridge}, "available", bridge},
		{"incompatible SDK", resolvedUpdateTarget{Family: "android", Current: &old, sdk: &sdk}, []recommendedRelease{android}, "unavailable", uuid.Nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := recommendUpdate(tc.target, tc.releases)
			if got.Status != tc.status || (tc.id != uuid.Nil && (got.ReleaseID == nil || *got.ReleaseID != tc.id)) || (tc.id == uuid.Nil && got.ReleaseID != nil) {
				t.Fatalf("recommendation = %#v, want %s / %s", got, tc.status, tc.id)
			}
		})
	}
}
