#!/usr/bin/env python3
"""Publish only reviewed public assets via the authenticated GitHub CLI."""
import json
from pathlib import Path
import subprocess

ROOT=Path(__file__).resolve().parents[1]
REPO='repos/weige582818/-'

def run(args, **kwargs):
    return subprocess.run(args,cwd=ROOT,text=True,check=True,timeout=120,**kwargs)

def api(path,data=None,method='GET'):
    args=['gh','api','--method',method,REPO+path]
    if data is not None: args+=['--input','-']
    result=run(args,input=json.dumps(data) if data is not None else None,capture_output=True)
    return json.loads(result.stdout)

def main():
    if run(['git','status','--porcelain','--untracked-files=no'],capture_output=True).stdout.strip():
        raise SystemExit('请先提交修改，再发布。')
    run(['npm','test'])
    run(['python3','-m','unittest','discover','-s','tests','-p','test_*.py'])
    run(['node','--check','public/app.js'])
    entries=[]
    tracked=run(['git','ls-files','public'],capture_output=True).stdout.splitlines()
    for name in tracked:
        path=ROOT/name
        if path.is_symlink(): raise SystemExit('发布目录不允许符号链接')
        entries.append({'path':str(path.relative_to(ROOT/'public')),'type':'blob','mode':'100644','content':path.read_text()})
    ref=api('/git/ref/heads/gh-pages')
    tree=api('/git/trees',{'tree':entries},'POST')
    commit=api('/git/commits',{'message':'Publish verified Hualong frontend','tree':tree['sha'],'parents':[ref['object']['sha']]},'POST')
    api('/git/refs/heads/gh-pages',{'sha':commit['sha'],'force':False},'PATCH')
    print('已更新 gh-pages：'+commit['sha']+'；请检查 Pages 构建状态。')

if __name__=='__main__':
    try: main()
    except subprocess.CalledProcessError as exc:
        print(exc.stderr or '命令执行失败')
        raise SystemExit(exc.returncode)
