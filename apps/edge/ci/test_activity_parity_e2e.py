"""The Edge-only proof-of-play oracle must fail on missing or wrong evidence."""
import copy
import unittest

from activity_parity_e2e import iso, verify_edge_activity, verify_edge_windows


class EdgeActivityTest(unittest.TestCase):
    def setUp(self):
        self.outage = (100, 125)
        self.records = [
            dict(sessionType="presentation", presentationId="loop", trigger="direct",
                 terminalReason="takeover"),
            dict(sessionType="presentation", presentationId="alert", trigger="takeover",
                 terminalReason="schedule_transition"),
            dict(sessionType="presentation", presentationId="loop", trigger="direct"),
        ]
        for trigger, presentation, item, started, duration, reason in [
            ("direct", "loop", "a", 1, 4000, "expected_item_boundary"),
            ("direct", "loop", "b", 5, 4000, "expected_item_boundary"),
            ("direct", "loop", "a", 9, 2000, "takeover"),
            ("takeover", "alert", "c", 11, 5000, "expected_item_boundary"),
            ("takeover", "alert", "c", 16, 5000, "expected_item_boundary"),
            ("direct", "loop", "a", 101, 4000, "expected_item_boundary"),
            ("direct", "loop", "b", 105, 4000, "expected_item_boundary"),
            ("direct", "loop", "a", 109, 4000, "expected_item_boundary"),
        ] + [
            ("direct", "loop", item, 130 + index * 8 + offset, 4000, "expected_item_boundary")
            for index in range(30) for item, offset in [("a", 0), ("b", 4)]
        ]:
            self.records.append(dict(
                sessionType="playlist_item", presentationId=presentation, trigger=trigger,
                contentType="image", playlistItemId=item, startedAt=iso(started),
                actualDurationMs=duration, terminalReason=reason,
            ))

    def verify(self, records):
        verify_edge_activity(records, "loop", "alert", {"a", "b"}, {"c"}, self.outage)

    def test_expected_records_pass(self):
        self.verify(self.records)

    def test_missing_offline_plays_fail(self):
        with self.assertRaisesRegex(AssertionError, "offline item sessions"):
            self.verify([record for record in self.records if record.get("startedAt") != iso(109)])

    def test_too_few_item_sessions_fails(self):
        with self.assertRaisesRegex(AssertionError, "too few proof-of-play loop sessions"):
            self.verify(self.records[:11])

    def test_wrong_item_fails(self):
        records = copy.deepcopy(self.records)
        records[3]["playlistItemId"] = "wrong"
        with self.assertRaisesRegex(AssertionError, "unexpected loop items"):
            self.verify(records)

    def test_wrong_duration_fails(self):
        records = copy.deepcopy(self.records)
        records[3]["actualDurationMs"] = 5000
        with self.assertRaisesRegex(AssertionError, "boundaries off the schedule"):
            self.verify(records)

    def test_missing_takeover_ending_fails(self):
        records = copy.deepcopy(self.records)
        records[1]["terminalReason"] = None
        with self.assertRaisesRegex(AssertionError, "takeover did not end"):
            self.verify(records)


class EdgeWindowsTest(unittest.TestCase):
    def test_expected_coverage_passes(self):
        verify_edge_windows([(1, "confirmed", 0, 130000, 130000, "assignment")],
                            [(0, None, "playing")], {"neverStarted": 0, "offlineMisses": 0})

    def test_missing_coverage_fails(self):
        with self.assertRaisesRegex(AssertionError, "missing or overlapping root coverage"):
            verify_edge_windows([(1, "partial", 0, 130000, 100000, "assignment")],
                                [(0, 100000, "completed")], {"neverStarted": 0, "offlineMisses": 0})

    def test_no_measurable_window_fails(self):
        with self.assertRaisesRegex(AssertionError, "no measurable"):
            verify_edge_windows([(1, "not_measurable", 0, 5000, 0, "assignment")],
                                [], {"neverStarted": 0, "offlineMisses": 0})

    def test_wrong_reported_coverage_fails(self):
        with self.assertRaisesRegex(AssertionError, "server reported different"):
            verify_edge_windows([(1, "partial", 0, 130000, 100000, "assignment")],
                                [(0, None, "playing")], {"neverStarted": 0, "offlineMisses": 0})


if __name__ == "__main__":
    unittest.main()
