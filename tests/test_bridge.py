import importlib.util
import json
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from pathlib import Path

spec = importlib.util.spec_from_file_location('bridge', Path(__file__).parents[1] / 'scripts/bridge.py')
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)

class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root/'display/history').mkdir(parents=True)
        (self.root/'tracking').mkdir()
        self.write('display/daily.json', {'trade_date':'2026-11-30','stats':{'candidates':2,'pushed':0},'picks':[{'thscode':'000001.SZ','name':'测试','pushed':False,'secret':'private','gates':[{'gate':'gap','passed':False,'detail':'未通过'}]}],'secret':'private'})
        self.write('display/review.json', {'trade_date':'2026-11-27','hit_count':0,'hit_rate_pct':None})
        self.write('display/stats.json', {'to_date':'2026-09-18','pushed':3,'hit_rate_pct':0,'mean_pct':1.5})
    def write(self,path,data):
        (self.root/path).write_text(json.dumps(data),encoding='utf-8')
    def test_whitelist_and_preserve_zero(self):
        s=bridge.build_snapshot(self.root, now='2026-11-30T09:00:00+00:00')
        self.assertNotIn('secret',json.dumps(s))
        self.assertEqual(s['daily']['picks'][0]['code'],'000001.SZ')
        self.assertEqual(s['stats']['hit_rate_pct'],0)
        self.assertIsNone(s['review']['hit_rate_pct'])
    def test_dates_and_stale_warning(self):
        s=bridge.build_snapshot(self.root, now='2026-11-30T09:00:00+00:00')
        self.assertEqual(s['review']['trade_date'],'2026-11-27')
        self.assertTrue(any('2026-09-18' in v for v in s['quality']))
    def test_tracking_dedup_prefers_latest_settlement(self):
        row={'push_date':'2026-11-27','slot':'morning','line':'高位','code':'000001.SZ','settled':False}
        (self.root/'tracking/pushes.jsonl').write_text(json.dumps(row)+'\n'+json.dumps({**row,'settled':True,'hit':0})+'\n')
        s=bridge.build_snapshot(self.root)
        self.assertEqual(len(s['tracking']),1)
        self.assertTrue(s['tracking'][0]['settled'])
        self.assertEqual(s['tracking'][0]['hit'],0)
    def test_malformed_source_fails_without_partial_snapshot(self):
        (self.root/'display/daily.json').write_text('{bad')
        with self.assertRaises(ValueError): bridge.build_snapshot(self.root)
    def test_unknown_command_rejected(self):
        with self.assertRaises(ValueError): bridge.command_for('rm -rf ~',Path('/safe'))
    def test_draft_command_never_tracks_or_uses_shell(self):
        cmd=bridge.command_for('review',Path('/safe'))
        self.assertEqual(cmd[0],'/safe/.venv/bin/python')
        self.assertIn('--no-track',cmd)
        self.assertEqual(cmd[-1],'review')
    def test_bad_history_not_silently_skipped(self):
        (self.root/'display/history/review-2026-11-20.json').write_text('invalid')
        s=bridge.build_snapshot(self.root)
        self.assertTrue(any('review-2026-11-20' in q for q in s['quality']))
    def test_report_redacts_tokens_and_paths(self):
        text='token=github_pat_example123 webhook https://open.feishu.cn/open-apis/bot/v2/hook/abc /Users/example/private'
        out=bridge.clean_report(text)
        self.assertNotIn('github_pat_example123',out)
        self.assertNotIn('/Users/example/private',out)
        self.assertNotIn('/hook/abc',out)
    def test_reports_label_strategy_not_delivery(self):
        (self.root/'display/push_review.md').write_text('### 📈 推送成功率\n测试')
        s=bridge.build_snapshot(self.root)
        self.assertIn('策略命中率',s['reports']['review'])
        self.assertNotIn('推送成功率',s['reports']['review'])

    def test_ack_network_loss_preserves_completed_outcome(self):
        config={'data_root':str(self.root),'engine_root':'/safe','api_base':'https://example.test','sync_token':'test'}
        state_dir=self.root/'state'
        calls=[]
        def request(config,path,body=None):
            calls.append(path)
            if path=='/api/agent/jobs': return {'job':{'id':'job1','action':'sync','lease_token':'lease'}}
            if path=='/api/agent/snapshot': return {'ok':True}
            raise TimeoutError('Response lost after server commit')
        with patch.object(bridge,'request_api',side_effect=request):
            with self.assertRaises(TimeoutError): bridge.sync_once(config,state_dir)
        state=json.loads((state_dir/'bridge-state.json').read_text())
        self.assertEqual(state['ack']['body']['status'],'completed')

    def test_expired_ack_does_not_block_future_sync(self):
        config={'data_root':str(self.root),'engine_root':'/safe','api_base':'https://example.test','sync_token':'test'}
        state_dir=self.root/'state';state_dir.mkdir()
        bridge.atomic_json(state_dir/'bridge-state.json',{'ack':{'id':'old','body':{'lease_token':'expired','status':'completed'}}})
        calls=[]
        def request(config,path,body=None):
            calls.append(path)
            if path.endswith('/old'): raise HTTPError('https://example.test',409,'Expired',{},None)
            if path=='/api/agent/jobs': return {'job':None}
            return {'ok':True}
        with patch.object(bridge,'request_api',side_effect=request): bridge.sync_once(config,state_dir)
        self.assertIn('/api/agent/snapshot',calls)
        self.assertNotIn('ack',json.loads((state_dir/'bridge-state.json').read_text()))

if __name__=='__main__': unittest.main()
