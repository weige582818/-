#!/usr/bin/env python3
"""Outbound-only adapter. Reads published artifacts; never imports proprietary engine code."""
import argparse
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from urllib.request import Request, urlopen
from urllib.parse import urlparse
from urllib.error import HTTPError

DAILY_STATS = ('candidates', 'passed', 'pushed', 'first_board_count', 'ice_day')
PICK = ('name', 'score', 'boards', 'industry', 'gap_pct', 'pushed')
REVIEW = ('trade_date', 'hit_rate_pct', 'pushed_count', 'hit_count', 'miss_count', 'limit_up_total', 'second_board_total', 'above_third_total')
STATS = ('from_date', 'to_date', 'pushed', 'hit_rate_pct', 'mean_pct', 'notes')
TRACK = ('push_date', 'slot', 'line', 'name', 'code', 'board', 'score', 'reason', 'hit', 'promoted', 'settled', 'settle_date')
MARKET = ('trade_date', 'up_count', 'down_count', 'flat_count', 'limit_up_count', 'limit_down_count', 'break_count', 'break_rate_pct', 'highest_streak', 'sentiment_label', 'sentiment_score', 'index_close', 'run_at')
DATE = re.compile(r'^\d{4}-\d{2}-\d{2}$')


def clean_report(text):
    text = re.sub(r'github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9_]+', '[凭据已移除]', str(text))
    text = re.sub(r'https?://[^\s]*?(?:hook|token|secret)[^\s]*', '[私密链接已移除]', text, flags=re.I)
    text = re.sub(r'/(?:Users|home)/[^\s`]+', '[本机路径]', text)
    text = re.sub(r'(?i)(?:api[_-]?key|password|secret|token)\s*[:=]\s*[^\s,]+', '[凭据已移除]', text)
    return text.replace('推送成功率', '策略命中率（非消息投递成功率）').replace('寻龙诀', '化龙真经')[:60000]


def select(data, keys):
    if not isinstance(data, dict):
        raise ValueError('Expected object')
    out = {}
    for k in keys:
        v = data.get(k)
        if isinstance(v, float) and not math.isfinite(v):
            v = None
        if isinstance(v, str):
            v = clean_report(v)[:2000]
        if isinstance(v, list):
            v = [clean_report(x)[:2000] for x in v[:30] if isinstance(x,str)]
        out[k] = v
    return out


def read_json(path, required=False):
    if not path.exists() and not required:
        return {}
    data = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(data, dict):
        raise ValueError('Expected object: '+path.name)
    return data


def market(data):
    if not isinstance(data, dict):
        return None
    out = select(data, MARKET)
    out['index_pct'] = [select(v, ('name','pct','thscode')) for v in data.get('index_pct', [])[:10]]
    return out


def build_snapshot(data_root, now=None, report_overrides=None):
    root = Path(data_root)
    display = root/'display'
    d = read_json(display/'daily.json', required=True)
    r = read_json(display/'review.json')
    s = read_json(display/'stats.json')
    trade_date = d.get('trade_date')
    if not isinstance(trade_date,str) or not DATE.fullmatch(trade_date):
        raise ValueError('Invalid daily trade date')
    quality = []
    picks = []
    for p in d.get('picks', []):
        item = select(p,PICK)
        item['code'] = p.get('thscode',p.get('code'))
        item['gates'] = [select(g,('gate','passed','detail')) for g in p.get('gates',[])[:60]]
        picks.append(item)
    if len(picks)>6000:
        raise ValueError('Too many candidates')
    dedup = {}
    track_path = root/'tracking/pushes.jsonl'
    if track_path.exists():
        for line in track_path.read_text(encoding='utf-8').splitlines():
            if not line.strip(): continue
            row = select(json.loads(line),TRACK)
            key = tuple(row[k] for k in ('push_date','slot','line','code'))
            if key not in dedup or row.get('settled') or not dedup[key].get('settled'):
                dedup[key] = row
    tracking = sorted(dedup.values(), key=lambda v: (v.get('push_date') or '',v.get('code') or ''),reverse=True)
    if len(tracking)>10000:
        quality.append('推送跟踪超过 10000 条，网页展示最近 10000 条，本机完整记录保留。')
        tracking=tracking[:10000]
    history = []
    for p in sorted((display/'history').glob('review-*.json'), reverse=True)[:1000]:
        try:
            history.append(select(read_json(p),('trade_date','pushed_count','hit_rate_pct','hit_count')))
        except (ValueError,OSError):
            quality.append('历史文件未能读取：'+p.name)
    if not r:
        quality.append('尚无复盘产物。')
    elif r.get('trade_date') != trade_date:
        quality.append('复盘数据日期为 '+str(r.get('trade_date'))+'，与当前竞价日不同。')
    if not s:
        quality.append('尚无统计产物。')
    elif s.get('to_date') != trade_date:
        quality.append('引擎统计截止 '+str(s.get('to_date'))+'，不能作为当前累计胜率。')
    if s.get('pushed') is not None and s['pushed']<10:
        quality.append('引擎统计样本少于 10 条，仅展示数字，不形成结论。')
    quality.append('策略命中与消息投递是不同指标；跟踪记录未提供收益时不计算收益率。')
    reports = {}
    for slot in ('morning','review'):
        p = display/('push_'+slot+'.md')
        raw = (report_overrides or {}).get(slot)
        if raw is None:
            raw = p.read_text(encoding='utf-8') if p.exists() else '尚未生成该时段报告。'
        reports[slot] = clean_report(raw)
    return {
        'schema_version':1,
        'synced_at':now or datetime.now(timezone.utc).isoformat(),
        'trade_date':trade_date,
        'daily':{'trade_date':trade_date,'run_at':d.get('run_at'),'stats':select(d.get('stats',{}),DAILY_STATS),'picks':picks,'market':market(d.get('market'))},
        'review':{**select(r,REVIEW),'market':market(r.get('market'))},
        'stats':select(s,STATS),
        'tracking':tracking,'reports':reports,'history':history,'quality':quality[:100],
    }


def command_for(action, engine_root):
    if action not in ('morning','review'):
        raise ValueError('Action is not in the allowlist')
    root = Path(engine_root).resolve()
    return [str(root/'.venv/bin/python'),str(root/'scripts/push_daily.py'),'--no-track','--slot',action]


def request_api(config, path, body=None):
    base = config['api_base'].rstrip('/')
    parsed = urlparse(base)
    if parsed.scheme != 'https' and not (parsed.scheme=='http' and parsed.hostname in ('127.0.0.1','localhost')):
        raise ValueError('HTTPS required')
    req = Request(base+path, data=json.dumps(body,ensure_ascii=False,allow_nan=False).encode() if body is not None else None,
                  headers={'Authorization':'Bearer '+config['sync_token'],'Content-Type':'application/json'})
    # Never send a bearer credential across a redirect to another host.
    import urllib.request
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args,**kwargs):
            return None
    with urllib.request.build_opener(NoRedirect).open(req, timeout=45) as res:
        return json.load(res)


def atomic_json(path, data):
    tmp = path.with_suffix('.tmp')
    fd = os.open(tmp, os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
    with os.fdopen(fd,'w') as f:
        json.dump(data,f,ensure_ascii=False,allow_nan=False)
    tmp.replace(path)


def sync_once(config, state_dir):
    state_dir=Path(state_dir)
    state_dir.mkdir(parents=True,exist_ok=True,mode=0o700)
    with (state_dir/'bridge.lock').open('w') as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            return
        state_path=state_dir/'bridge-state.json'
        state=read_json(state_path)
        overrides={}
        for slot in ('morning','review'):
            p=state_dir/(slot+'-draft.json')
            if p.exists():
                draft=read_json(p)
                if draft.get('trade_date')==read_json(Path(config['data_root'])/'display/daily.json').get('trade_date'):
                    overrides[slot]=draft['text']
        # Retry an outstanding ACK before claiming new work. Never rerun an already completed job.
        if state.get('ack'):
            try:
                request_api(config,'/api/agent/jobs/'+state['ack']['id'],state['ack']['body'])
            except HTTPError as exc:
                if exc.code != 409:
                    raise
                exc.close()
                print('旧任务租约已终止，继续同步；未重复执行任务。')
            del state['ack']; atomic_json(state_path,state)
        job=request_api(config,'/api/agent/jobs').get('job')
        outcome=None
        if job:
            try:
                action=job['action']
                if action not in ('sync','morning','review'): raise ValueError('Unsupported action')
                if action!='sync':
                    result=subprocess.run(command_for(action,config['engine_root']),cwd=config['engine_root'],
                        env={**os.environ,'XLP_DATA':config['data_root']},capture_output=True,text=True,timeout=180,check=True)
                    overrides[action]=clean_report(result.stdout)
                    date=read_json(Path(config['data_root'])/'display/daily.json')['trade_date']
                    atomic_json(state_dir/(action+'-draft.json'),{'trade_date':date,'text':overrides[action]})
                outcome={'lease_token':job['lease_token'],'status':'completed','message':'数据同步完成' if action=='sync' else '草稿已生成并同步；未发送消息'}
            except Exception as exc:
                outcome={'lease_token':job['lease_token'],'status':'failed','message':'本机处理失败：'+type(exc).__name__}
        try:
            snapshot=build_snapshot(config['data_root'],report_overrides=overrides)
            stable={**snapshot,'synced_at':None}
            digest=hashlib.sha256(json.dumps(stable,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
            if job or state.get('digest')!=digest or time.time()-state.get('uploaded_at',0)>900:
                request_api(config,'/api/agent/snapshot',snapshot)
                state.update(digest=digest,uploaded_at=time.time())
                atomic_json(state_path,state)

        except Exception:
            if job:
                state['ack']={'id':job['id'],'body':{'lease_token':job['lease_token'],'status':'failed','message':'快照同步失败，上一个有效版本保留'}}
                atomic_json(state_path,state)
            raise
        if job:
            # Persist the actual outcome before ACK. A lost response must never
            # turn completed work into a failed outcome on the next retry.
            state['ack']={'id':job['id'],'body':outcome}
            atomic_json(state_path,state)
            request_api(config,'/api/agent/jobs/'+job['id'],outcome)
            del state['ack']
            atomic_json(state_path,state)
        print('同步检查完成',datetime.now(timezone.utc).isoformat())


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--data-root',default=str(Path.home()/'xlp-data'))
    ap.add_argument('--dry-run',action='store_true')
    ap.add_argument('--output',type=Path)
    ap.add_argument('--config',type=Path,default=Path(__file__).resolve().parents[1]/'.local/bridge.json')
    args=ap.parse_args()
    if args.dry_run:
        snapshot=build_snapshot(args.data_root)
        if args.output:
            args.output.parent.mkdir(parents=True,exist_ok=True)
            atomic_json(args.output,snapshot)
        print(json.dumps({'trade_date':snapshot['trade_date'],'candidates':len(snapshot['daily']['picks']),'tracking':len(snapshot['tracking']),'history':len(snapshot['history']),'quality':snapshot['quality']},ensure_ascii=False,indent=2))
    else:
        config=read_json(args.config,required=True)
        sync_once(config,args.config.parent)

if __name__=='__main__':
    try: main()
    except Exception as exc:
        print('桥接失败：'+type(exc).__name__+'；未覆盖有效云端快照。',file=sys.stderr)
        sys.exit(1)
