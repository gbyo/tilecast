package opstatus

// RecapPlayback is the measured-now fleet health from Activity.
type RecapPlayback struct {
	Healthy  int64
	Impaired int64
	Measured int64
}

// RecapInput is what the recap sentence reads. IncidentsKnown is false when
// the attention count could not include incidents, for example because the
// caller cannot read Activity: the count is then a floor. Playback is nil
// when it could not be measured; unavailable data never becomes zero.
type RecapInput struct {
	Total          int
	Online         int
	AttentionCount int
	IncidentsKnown bool
	Playback       *RecapPlayback
}

// RecapAttention is how many screens need attention and how sure the count
// is. Kind is "none", "exact", or "atLeast".
type RecapAttention struct {
	Kind  string `json:"kind"`
	Count int    `json:"count"`
}

// Recap is one sentence about the fleet, as domain facts. Clients choose and
// translate the words. Kind is allOnline, mostOnline, someOnline, fewOnline,
// noneOnline, allOnlineHealthyPlayback, allOnlineNoHealthyPlayback,
// singleScreen, singleScreenHealthyPlayback, or
// singleScreenNoHealthyPlayback.
type Recap struct {
	Kind      string         `json:"kind"`
	Online    int            `json:"online"`
	Total     int            `json:"total"`
	Attention RecapAttention `json:"attention"`
}

// connectionKind uses exact integer cut-offs: "most" is at least two thirds
// online and "few" is under one third.
func connectionKind(online, total int) string {
	switch {
	case online >= total:
		return "allOnline"
	case online == 0:
		return "noneOnline"
	case online*3 >= total*2:
		return "mostOnline"
	case online*3 < total:
		return "fewOnline"
	default:
		return "someOnline"
	}
}

// playbackClaim folds playback into a clean summary only when it contradicts
// it: the Players confirm all of the fleet, or none of it while some screen is
// impaired. A fleet with nothing to play is unmeasured, not unhealthy.
func playbackClaim(total int, playback *RecapPlayback) string {
	if playback == nil {
		return ""
	}
	if playback.Measured > 0 && playback.Measured == int64(total) && playback.Healthy == playback.Measured {
		return "healthy"
	}
	if playback.Measured > 0 && playback.Healthy == 0 && playback.Impaired > 0 {
		return "none"
	}
	return ""
}

// DeriveRecap is Studio's Overview recap rule, run on the Server so native
// clients describe the fleet with the same sentence. Studio
// (apps/dashboard/src/components/overview/recap.ts) and this function run
// the shared corpus in packages/api-schema/operations/overview-recap.json.
// It returns nil when there are no screens to describe.
func DeriveRecap(input RecapInput) *Recap {
	total, online := input.Total, input.Online
	if total == 0 {
		return nil
	}
	attention := RecapAttention{Kind: "none"}
	if input.AttentionCount > 0 {
		attention = RecapAttention{Kind: "exact", Count: input.AttentionCount}
		if !input.IncidentsKnown {
			attention.Kind = "atLeast"
		}
	}
	claim := ""
	if online == total && input.IncidentsKnown && attention.Kind == "none" {
		claim = playbackClaim(total, input.Playback)
	}
	recap := &Recap{Online: online, Total: total, Attention: attention}
	switch {
	case total == 1 && claim == "healthy":
		recap.Kind = "singleScreenHealthyPlayback"
	case total == 1 && claim == "none":
		recap.Kind = "singleScreenNoHealthyPlayback"
	case total == 1:
		recap.Kind = "singleScreen"
	case claim == "healthy":
		recap.Kind = "allOnlineHealthyPlayback"
	case claim == "none":
		recap.Kind = "allOnlineNoHealthyPlayback"
	default:
		recap.Kind = connectionKind(online, total)
	}
	return recap
}
