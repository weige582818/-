#!/usr/bin/env python3
"""Install a single outbound sync LaunchAgent after the cloud endpoint is verified."""
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
from urllib.parse import urlparse
from urllib.request import urlopen
root=Path(__file__).resolve().parents[1]
config=root/'.local/bridge.json'
data=json.loads(config.read_text())
url=data['api_base'].rstrip('/')
if urlparse(url).scheme!='https':
    raise SystemExit('请先将 .local/bridge.json 的 api_base 配置为已部署的 HTTPS 后端。')
with urlopen(url+'/api/health',timeout=30) as response:
    if not json.load(response).get('ok'): raise SystemExit('后端健康检查未通过')
subprocess.run([sys.executable,str(root/'scripts/bridge.py'),'--config',str(config)],check=True)
label='com.hualong-zhenjing.sync'
path=Path.home()/'Library/LaunchAgents'/f'{label}.plist'
path.parent.mkdir(parents=True,exist_ok=True)
service={'Label':label,'ProgramArguments':[sys.executable,str(root/'scripts/bridge.py'),'--config',str(config)],'RunAtLoad':True,'StartInterval':60,'WorkingDirectory':str(root),'StandardOutPath':str(root/'.local/bridge.log'),'StandardErrorPath':str(root/'.local/bridge-error.log'),'ProcessType':'Background'}
path.write_bytes(plistlib.dumps(service));path.chmod(0o600)
subprocess.run(['launchctl','bootout',f'gui/{os.getuid()}/{label}'],capture_output=True)
subprocess.run(['launchctl','bootstrap',f'gui/{os.getuid()}',str(path)],check=True)
print('已安装每分钟检查同步的 LaunchAgent；原 Hermes 定时任务保持原样。')
