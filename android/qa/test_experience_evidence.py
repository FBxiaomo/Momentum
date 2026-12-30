import unittest
from experience_evidence import capture_metrics, parse_frames, summarize

class FrameEvidenceTest(unittest.TestCase):
    def test_impossible_gpu_clock_is_not_a_multi_day_frame(self):
        body = """Uptime: 194000 Realtime: 196000
---PROFILEDATA---
Flags,FrameCompleted,IntendedVsync,FrameDeadline,
0,20548107098128495,191385397661,191402064327,
0,191635556500,191202064335,191368730995,
---PROFILEDATA---"""
        result = summarize(*parse_frames(body))
        self.assertEqual(result["invalid_rows"], 1)
        self.assertEqual(result["p95_ms"], 433.492)
        self.assertEqual(result["missed_deadlines"], 1)

    def test_multiple_tables_flags_sentinel_deadline_and_duplicates(self):
        body = """---PROFILEDATA---
Flags,FrameCompleted,IntendedVsync,FrameDeadline,
0,18000000,1000000,17500000,
0,36000000,20000000,36666667,
1,99000000,9900,9000,
0,9223372036854775807,5,11,
0,0,33,90,
0,nope,15,80,
---PROFILEDATA---"""
        result = summarize(*parse_frames(body+"\nWindow: B\n"+body))
        self.assertEqual((result["valid_frames"],result["invalid_rows"],result["duplicate_rows"]),(2,8,2))
        self.assertEqual((result["p50_ms"],result["p95_ms"],result["missed_deadlines"]),(16,17,1))

    def test_older_api_no_deadline_and_empty_not_zero_latency(self):
        s=summarize(*parse_frames("---PROFILEDATA---\nFlags,IntendedVsync,FrameCompleted\n0,5,1000005\n---PROFILEDATA---"))
        self.assertEqual(s["p95_ms"],1)
        self.assertIsNone(s["missed_deadlines"])
        self.assertIsNone(summarize(*parse_frames("no process found"))["p95_ms"])

    def test_short_rows_mark_invalid(self):
        self.assertEqual(parse_frames("---PROFILEDATA---\nFlags,IntendedVsync,FrameCompleted\n0,1\n---PROFILEDATA---"),([],1,0))

    def test_stage_time_excludes_impossible_clocks_and_duplicate_rows(self):
        rows = """---PROFILEDATA---
Flags,IntendedVsync,DrawStart,SyncQueued,SyncStart,FrameCompleted,GpuCompleted,IssueDrawCommandsStart
0,100,200,1000200,2000200,5000200,4800200,2800200
0,100,200,1000200,2000200,5000200,4800200,2800200
0,6000000,0,8000000,7100000,9100000,9223372036854775807,8100000
---PROFILEDATA---"""
        result = capture_metrics(rows)
        self.assertEqual(result["valid_frames"], 2)
        self.assertEqual(result["stages"]["draw"], {"n": 1, "p50_ms": 1, "p95_ms": 1})
        self.assertEqual(result["stages"]["sync_wait"]["n"], 1)
        self.assertEqual(result["stages"]["gpu_completion"]["p50_ms"], 2)
        self.assertNotIn("app", result["stages"])
