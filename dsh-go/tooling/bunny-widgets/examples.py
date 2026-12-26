# SPDX-License-Identifier: AGPL-3.0-only
import json
from pathlib import Path


def block(mode, title, kind='interactive', **data):
    caps = 'resize,download'
    if mode == 'form':
        caps = 'submitForm'
    if mode == 'flow':
        caps = 'sendPrompt'
    raw = json.dumps(dict(mode=mode, **data), ensure_ascii=False)
    return f'''<mavis-widget version="1" kind="{kind}" title="{title}" streaming="complete" theme="app" capabilities="{caps}" policy="local-only">
<mavis-data name="bunny" type="application/json">{raw}</mavis-data>
<mavis-fallback>{title} · 离线演示</mavis-fallback>
</mavis-widget>'''


def examples():
    items = [block(mode, title) for mode,title in [
        ('sine','正弦函数'),('pid','PID 阶跃响应'),('rc','RC 充放电'),('ac','三相交流'),
        ('projectile','抛体运动'),('spring','弹簧振子')]]
    items += [
        block('dashboard','销售示例','dashboard',series=[
            dict(name='线上',values=[22,37,33,59]),dict(name='门店',values=[17,26,49,47])],
            labels=['1月','2月','3月','4月']),
        block('interest','复利计算'),block('matrix','矩阵变换'),
        block('flow','交付流程','diagram',nodes=['提交','构建','验收'],details=['检查变更','生成产物','核对清单'],prompt='如何验收？'),
        block('form','反馈','form',fields=['主题','意见']),
        '先看波形。\n'+items[0]+'\n再看运动。\n'+items[4]+'\n试试拖动参数。',
    ]
    return items


if __name__ == '__main__':
    Path(__file__).with_name('examples.json').write_text(json.dumps(examples(), ensure_ascii=False,indent=2)+'\n',encoding='utf8')
