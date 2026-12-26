#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""V2.3 local browser fixtures for the APK-owned bunny-browser.js asset.

Every page is a self-built fixture served through Playwright route
interception for the synthetic origin https://fixture.example; nothing reaches
a real network host. The production asset from the repository is executed
verbatim in Chromium. This is host-side Chromium behaviour only and does not
replace Android WebView device acceptance.
"""
import argparse
import json
import sys
import time
import traceback
from pathlib import Path
from shutil import which
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

VIEWPORT = {"width": 390, "height": 700}

FIXTURES = {}

FIXTURES["/dynamic"] = """<!doctype html><html><head><meta charset="utf-8"><title>动态页面</title>
<style>a,input{display:block;width:180px;height:36px}body{font-size:16px}</style></head><body>
<h1 id="h">动态页面</h1>
<a href="/docs/a">文档甲</a>
<input type="search" aria-label="站内搜索">
</body></html>"""

FIXTURES["/async"] = """<!doctype html><html><head><meta charset="utf-8"><title>异步页面</title></head><body>
<h1>异步页面</h1>
<p id="status">加载中</p>
<div id="content"></div>
<script>
setTimeout(function () {
  document.getElementById('status').textContent = '已加载';
  var p = document.createElement('p');
  p.textContent = '异步内容已完成';
  document.getElementById('content').appendChild(p);
}, 1200);
</script>
</body></html>"""

FIXTURES["/form"] = """<!doctype html><html><head><meta charset="utf-8"><title>搜索表单</title>
<style>input,button{display:block;width:180px;height:36px}</style></head><body>
<h1>搜索表单</h1>
<form action="/search" method="get" onsubmit="window.__submitted=true">
<label>站内搜索<input type="search" name="q" aria-label="站内搜索"></label>
<button type="submit">搜索</button>
</form>
<p>公开搜索结果</p>
</body></html>"""

FIXTURES["/form-protected"] = """<!doctype html><html><head><meta charset="utf-8"><title>登录表单</title></head><body>
<h1>登录表单</h1>
<form><input type="search" aria-label="搜索"><input type="email" name="email"></form>
</body></html>"""

FIXTURES["/select"] = """<!doctype html><html><head><meta charset="utf-8"><title>选择页面</title>
<style>select{display:block;width:180px;height:36px}</style></head><body>
<h1>选择页面</h1>
<select aria-label="语言">
<option value="en">English</option>
<option value="internal">French</option>
<option disabled>Disabled</option>
<option hidden>Hidden</option>
</select>
<p>公开说明</p>
</body></html>"""

FIXTURES["/iframe"] = """<!doctype html><html><head><meta charset="utf-8"><title>框架页面</title></head><body>
<h1>框架页面</h1>
<p>主页面内容 可见</p>
<a href="/docs/frame-main">主页面链接</a>
<iframe src="/frame" title="嵌套内容" width="300" height="120"></iframe>
</body></html>"""

FIXTURES["/frame"] = """<!doctype html><html><head><meta charset="utf-8"><title>框架内页</title></head><body>
<p>IFRAME-CONTENT-ONLY</p>
<a href="/docs/inside-frame">框架内链接</a>
</body></html>"""

FIXTURES["/shadow"] = """<!doctype html><html><head><meta charset="utf-8"><title>影子页面</title></head><body>
<h1>影子页面</h1>
<p>公开正文</p>
<a href="/docs/shadow-main">公开链接</a>
<div id="host"></div>
<script>
var root = document.getElementById('host').attachShadow({mode: 'open'});
root.innerHTML = '<p>SHADOW-ONLY-TEXT</p><a href="/docs/shadow-link">影子链接</a>';
</script>
</body></html>"""

FIXTURES["/scroll"] = """<!doctype html><html><head><meta charset="utf-8"><title>无限滚动</title>
<style>li{height:30px;overflow:hidden}body{margin:8px}</style></head><body>
<h1>无限滚动</h1>
<ul id="list"></ul>
<p id="status">已加载 0 条</p>
<div style="height:200px"></div>
<script>
var count = 0, loading = false;
function add(n) {
  var list = document.getElementById('list');
  for (var i = 0; i < n; i++) {
    count++;
    var li = document.createElement('li');
    li.textContent = '条目 ' + count;
    list.appendChild(li);
  }
  document.getElementById('status').textContent = '已加载 ' + count + ' 条';
}
add(30);
window.addEventListener('scroll', function () {
  if (loading) return;
  var nearBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 120;
  if (nearBottom && count < 90) {
    loading = true;
    setTimeout(function () { add(30); loading = false; }, 120);
  }
});
</script>
</body></html>"""

FIXTURES["/links"] = """<!doctype html><html><head><meta charset="utf-8"><title>链接页面</title>
<style>a{display:block;width:220px;height:36px}</style></head><body>
<h1>链接页面</h1>
<a href="/next">下一页</a>
<a href="https://outside.example/page">外部站点</a>
<a href="http://fixture.example/plain">非加密链接</a>
<a href="/guide/manual.pdf" download>下载手册</a>
<a href="/delete">删除账号</a>
<a href="/docs">使用说明</a>
</body></html>"""

FIXTURES["/next"] = """<!doctype html><html><head><meta charset="utf-8"><title>下一页</title></head><body>
<h1>下一页内容</h1>
<p>已到达下一页</p>
<a href="/docs">返回说明</a>
</body></html>"""

FIXTURES["/downloads"] = """<!doctype html><html><head><meta charset="utf-8"><title>下载页面</title>
<style>a{display:block;width:220px;height:36px}</style></head><body>
<h1>下载页面</h1>
<a href="/files/report.pdf" download="report.pdf">下载报告</a>
<a href="/files/report.pdf">查看报告</a>
<a href="/docs" ping="/track">带跟踪链接</a>
</body></html>"""

FIXTURES["/chinese"] = """<!doctype html><html><head><meta charset="utf-8"><title>中文页面 ＡＢＣ</title></head><body>
<h1>中文内容</h1>
<p>欢迎使用中文搜索</p>
<input type="search" aria-label="中文搜索框">
<p>密码提醒会被过滤</p>
</body></html>"""

FIXTURES["/dialog"] = """<!doctype html><html><head><meta charset="utf-8"><title>弹窗页面</title>
<style>summary,a{display:block;width:220px;height:36px}</style></head><body>
<h1>弹窗页面</h1>
<details><summary onclick="window.__beforeAlert=(window.__beforeAlert||0)+1;window.alert('提示弹窗');window.__afterAlert=(window.__afterAlert||0)+1">展开说明</summary><p>展开后的内容</p></details>
<dialog id="modal"><h2>模态弹窗内容</h2><p>请仔细阅读</p></dialog>
<a href="/docs/dialog">弹窗下链接</a>
</body></html>"""

FIXTURES["/relocate"] = """<!doctype html><html><head><meta charset="utf-8"><title>重定位页面</title>
<style>a,input{display:block;width:180px;height:36px}</style></head><body>
<h1>重定位页面</h1>
<div id="top"></div>
<a href="/docs/move">移动链接</a>
<input type="search" aria-label="移动输入框">
</body></html>"""

FIXTURES["/multi"] = """<!doctype html><html><head><meta charset="utf-8"><title>多步骤页面</title>
<style>a,input,select,button,summary{display:block;width:220px;height:36px}</style></head><body>
<h1>多步骤页面</h1>
<div role="tablist"><button role="tab" aria-controls="one" aria-selected="true">简介</button><button role="tab" aria-controls="two">更新</button></div>
<section role="tabpanel" id="one"><p>简介内容</p></section>
<section role="tabpanel" id="two" hidden><p>更新内容</p><table><tr><th>版本</th><th>说明</th></tr><tr><td>v2</td><td>稳定版</td></tr></table></section>
<button type="button" aria-controls="spec" aria-expanded="false">规格参数</button>
<section id="spec" hidden><p>处理器 M4</p></section>
<input type="search" aria-label="站内搜索">
<select aria-label="排序"><option>默认</option><option>最新</option></select>
<details><summary>更多设置</summary><p>高级选项已显示</p></details>
<a href="/step2">下一步</a>
</body></html>"""

FIXTURES["/step2"] = """<!doctype html><html><head><meta charset="utf-8"><title>第二步</title></head><body>
<h1>第二步</h1><p>第二步完成</p><a href="/docs/end">结束</a>
</body></html>"""

FIXTURES["/protected"] = """<!doctype html><html><head><meta charset="utf-8"><title>受保护页面</title></head><body>
<h1>受保护页面</h1><p>公开文字</p>
<form><input type="password" name="pw" placeholder="密码"><input type="search" aria-label="搜索"></form>
</body></html>"""

FIXTURES["/protected-captcha"] = """<!doctype html><html><head><meta charset="utf-8"><title>验证页面</title></head><body>
<h1>验证页面</h1><p>公开文字</p><label>验证码<input type="search"></label>
</body></html>"""

FIXTURES["/editor"] = """<!doctype html><html><head><meta charset="utf-8"><title>编辑器页面</title></head><body>
<h1>编辑器页面</h1><p>公开正文</p>
<div contenteditable="true">EDITOR-PRIVATE-TEXT</div>
</body></html>"""

FIXTURES["/handback"] = """<!doctype html><html><head><meta charset="utf-8"><title>交还页面</title>
<style>input,select{display:block;width:180px;height:36px}</style></head><body>
<h1>交还页面</h1>
<p>公开页面</p>
<input type="search" value="私人搜索词">
<select aria-label="城市"><option>北京</option><option selected>上海</option></select>
</body></html>"""


class FixtureServer:
    def __init__(self):
        self.requests = []
        self.violations = []

    def handle(self, route):
        url = route.request.url
        parsed = urlparse(url)
        self.requests.append(url)
        if parsed.scheme != "https" or parsed.netloc != "fixture.example":
            self.violations.append(url)
            route.abort()
            return
        body = FIXTURES.get(parsed.path)
        if body is None:
            route.fulfill(status=404, content_type="text/html; charset=utf-8",
                          body="<!doctype html><p>not found</p>")
        else:
            route.fulfill(status=200, content_type="text/html; charset=utf-8", body=body)

    def paths(self):
        return [urlparse(url).path for url in self.requests]


class Driver:
    def __init__(self, page, script):
        self.page = page
        self.script = script
        self.epoch = 0

    def cmd(self, action="inspect", data=None, commit=False, **extra):
        self.epoch += 1
        command = {"epoch": self.epoch, "action": action, "input": data or {}, "commit": commit}
        command.update(extra)
        return self.page.evaluate(self.script, command)

    def inspect(self, **data):
        return self.cmd("inspect", data)

    def find(self, result, label=None, kind=None):
        elements = result.get("elements") or []
        for element in elements:
            if (label is None or element.get("label") == label) and (kind is None or element.get("kind") == kind):
                return element
        raise AssertionError("element not found label=%r kind=%r in %r" %
                             (label, kind, [(item.get("kind"), item.get("label")) for item in elements]))


def expect(condition, message):
    if not condition:
        raise AssertionError(message)


def open_path(page, server, path):
    page.goto("https://fixture.example" + path)
    expect(not server.violations, "external request attempted: %r" % server.violations)


def install_input_recorder(page):
    page.evaluate("""() => {
      window.__events = [];
      for (const input of document.querySelectorAll('input[type=search]'))
        for (const name of ['input', 'change'])
          input.addEventListener(name, event => window.__events.push([name, event.target.value]));
    }""")


def case_dynamic_dom(page, d, server, downloads):
    open_path(page, server, "/dynamic")
    first = d.inspect()
    link = d.find(first, label="文档甲")
    search = d.find(first, kind="search")
    page.evaluate("document.getElementById('h').append(' 已更新')")
    expect(d.cmd("click", {"ref": link["ref"]}, commit=True) == {"error": "stale_ref"},
           "mutation must invalidate the old link ref")
    expect(d.cmd("fill", {"ref": search["ref"], "text": "旧引用"}, commit=True) == {"error": "stale_ref"},
           "mutation must invalidate the old search ref")
    second = d.inspect()
    expect("动态页面 已更新" in second.get("text", ""), "re-inspect shows the updated DOM")
    fresh_link = d.find(second, label="文档甲")
    expect(fresh_link["ref"] != link["ref"], "re-inspected link gets a new ref")
    expect(d.cmd("click", {"ref": link["ref"]}, commit=True) == {"error": "stale_ref"},
           "old link ref stays stale after re-inspect")
    expect(d.cmd("click", {"ref": fresh_link["ref"]}, commit=True) == {"destination": "https://fixture.example/docs/a"},
           "fresh link ref resolves")
    return {"staleAfterMutation": True, "freshRefDiffers": True}


def case_async_loading_wait(page, d, server, downloads):
    open_path(page, server, "/async")
    first = d.inspect()
    expect("异步内容已完成" not in first.get("text", ""), "delayed content is absent before the timer fires")
    expect("加载中" in first.get("text", ""), "initial loading text is visible")
    started = time.time()
    found = False
    waited = 0
    while time.time() - started < 6:
        current = d.inspect()
        if "异步内容已完成" in current.get("text", ""):
            found = True
            waited = int((time.time() - started) * 1000)
            expect("已加载" in current.get("text", ""), "status text updates with the async content")
            break
        time.sleep(0.05)
    expect(found, "host-style wait polling sees async content within timeout")
    expect(waited >= 100, "async content arrived after a real delay, not synchronously")
    expect("加载中" not in current.get("text", ""), "stale loading text replaced")
    return {"waitMs": waited, "asyncTextSeen": True}


def case_form_submit_boundaries(page, d, server, downloads):
    open_path(page, server, "/form")
    install_input_recorder(page)
    first = d.inspect()
    search = d.find(first, kind="search")
    expect(all((e.get("label") or "") != "搜索" for e in first.get("elements", [])),
           "submit buttons are not offered as browser actions")
    d.cmd("fill", {"ref": search["ref"], "text": "中文关键词"}, commit=True)
    expect(page.evaluate("document.querySelector('input[type=search]').value") == "中文关键词", "search value set")
    events = page.evaluate("window.__events")
    expect(events == [["input", "中文关键词"], ["change", "中文关键词"]], "input and change events fired once: %r" % events)
    expect(page.evaluate("window.__submitted === undefined"), "form was never submitted")
    expect("/search" not in server.paths(), "no form navigation request")
    expect(server.paths() == ["/form"] or server.paths() == ["/form", "/favicon.ico"],
           "only the fixture document was requested: %r" % server.paths())
    expect(d.cmd("fill", {"ref": search["ref"], "text": "旧引用"}, commit=True) == {"error": "stale_ref"},
           "ref is stale after commit")
    protected = open_protected_form(page, d, server, "/form-protected")
    return {"searchCommitted": True, "noSubmit": True, "protectedEmailForm": protected}


def open_protected_form(page, d, server, path):
    open_path(page, server, path)
    result = d.inspect()
    expect(result == {"error": "protected_page"}, "credential form must be protected: %r" % (result,))
    return True


def case_select_dropdown(page, d, server, downloads):
    open_path(page, server, "/select")
    first = d.inspect()
    select = d.find(first, kind="select")
    expect(select["options"] == ["English", "French"], "disabled/hidden options are excluded: %r" % (select["options"],))
    expect(d.cmd("select_option", {"ref": select["ref"], "values": ["internal"]}, commit=True) == {"error": "invalid_option"},
           "selecting by value instead of visible label is rejected")
    second = d.inspect()
    choice = d.find(second, kind="select")
    expect(d.cmd("select_option", {"ref": choice["ref"], "values": ["internal"]}, commit=True) == {"error": "invalid_option"},
           "value text is not an exact visible label")
    position = d.cmd("select_option", {"ref": choice["ref"], "values": ["French"]}, commit=True)
    expect(isinstance(position, dict) and "x" in position and "y" in position, "selection returns pointer position")
    expect(page.evaluate("document.querySelector('select').value") == "internal", "visible label French maps to value internal")
    expect(d.cmd("select_option", {"ref": choice["ref"], "values": ["French"]}, commit=True) == {"error": "stale_ref"},
           "selection clears refs")
    third = d.inspect()
    expect(d.find(third, kind="select")["ref"] != choice["ref"], "re-inspect yields a fresh select ref")
    return {"options": select["options"], "selectedValue": "internal", "invalidLabelRejected": True}


def case_iframe_isolation(page, d, server, downloads):
    open_path(page, server, "/iframe")
    result = d.inspect()
    text = result.get("text", "")
    expect("主页面内容" in text, "main document text is returned")
    expect("IFRAME-CONTENT-ONLY" not in json.dumps(result, ensure_ascii=False), "iframe text is never exposed")
    labels = [e.get("label") for e in result.get("elements", [])]
    expect("主页面链接" in labels, "main document link is listed")
    expect(all("框架" not in (label or "") for label in labels), "iframe links are never listed: %r" % labels)
    expect("/frame" in server.paths(), "fixture iframe was actually loaded by Chromium")
    link = d.find(result, label="主页面链接")
    expect(d.cmd("click", {"ref": link["ref"]}, commit=True) == {"destination": "https://fixture.example/docs/frame-main"},
           "main link still works")
    return {"iframeLoaded": True, "iframeTextExposed": False, "iframeLinkExposed": False}


def case_shadow_dom_isolation(page, d, server, downloads):
    open_path(page, server, "/shadow")
    result = d.inspect()
    dumped = json.dumps(result, ensure_ascii=False)
    expect("公开正文" in result.get("text", ""), "light DOM text is returned")
    expect("SHADOW-ONLY-TEXT" not in dumped, "shadow DOM text is not exposed")
    expect("影子链接" not in dumped, "shadow DOM links are not exposed")
    labels = [e.get("label") for e in result.get("elements", [])]
    expect(labels == ["公开链接"], "only light DOM links are listed: %r" % labels)
    return {"shadowTextExposed": False, "shadowLinkExposed": False}


def case_infinite_scroll(page, d, server, downloads):
    open_path(page, server, "/scroll")
    first = d.inspect()
    expect("条目 1" in first.get("text", ""), "first batch of rows is visible")
    expect("条目 31" not in first.get("text", ""), "second batch is not loaded yet")
    scrolls = 0
    loaded_more = False
    while scrolls < 12 and not loaded_more:
        d.cmd("scroll", {"direction": "down"}, commit=True)
        scrolls += 1
        deadline = time.time() + 1.5
        while time.time() < deadline:
            current = d.inspect()
            if "条目 31" in current.get("text", ""):
                loaded_more = True
                break
            time.sleep(0.05)
    expect(loaded_more, "scrolling to the bottom triggers the next async batch")
    edge_seen = False
    for _ in range(12):
        if "条目 90" in current.get("text", ""):
            break
        state = d.cmd("scroll", {"direction": "down"}, commit=True)
        scrolls += 1
        if state.get("edge") is True:
            edge_seen = True
        time.sleep(0.35)
        current = d.inspect()
    expect("条目 90" in current.get("text", ""), "repeated scrolls reach the final batch")
    expect(page.evaluate("document.getElementById('status').textContent") == "已加载 90 条", "final batch count is capped")
    return {"scrolls": scrolls, "loadedBatches": [30, 60, 90], "edgeObserved": edge_seen}


def case_link_navigation_guard(page, d, server, downloads):
    open_path(page, server, "/links")
    result = d.inspect()
    labels = [e.get("label") for e in result.get("elements", [])]
    expect(labels == ["下一页", "使用说明"], "only safe same-site HTTPS links are offered: %r" % labels)
    dumped = json.dumps(result.get("elements", []), ensure_ascii=False)
    for forbidden in ("外部站点", "非加密链接", "下载手册", "删除账号"):
        expect(forbidden not in dumped, "unsafe link excluded: %s" % forbidden)
    link = d.find(result, label="下一页")
    expect(d.cmd("click", {"ref": link["ref"]}, commit=True) == {"destination": "https://fixture.example/next"},
           "click commit returns the destination without navigating")
    expect(server.paths() == ["/links"] or server.paths() == ["/links", "/favicon.ico"],
           "browser asset itself never navigates: %r" % server.paths())
    expect(d.cmd("click", {"ref": link["ref"]}, commit=True) == {"error": "stale_ref"}, "commit clears refs")
    page.goto("https://fixture.example/next")
    next_page = d.inspect()
    expect("已到达下一页" in next_page.get("text", ""), "host navigation reaches the next page")
    back_link = d.find(next_page, label="返回说明")
    expect(d.cmd("click", {"ref": back_link["ref"]}, commit=True) == {"destination": "https://fixture.example/docs"},
           "next page link resolves")
    page.go_back()
    expect(page.url.endswith("/links"), "back returns to the links page")
    page.go_forward()
    expect(page.url.endswith("/next"), "forward returns to the next page")
    page.reload()
    expect("已到达下一页" in d.inspect().get("text", ""), "reload keeps the fixture page usable")
    return {"offered": ["下一页", "使用说明"], "destination": "https://fixture.example/next", "history": "back-forward-reload"}


def case_download_guard(page, d, server, downloads):
    open_path(page, server, "/downloads")
    result = d.inspect()
    labels = [e.get("label") for e in result.get("elements", [])]
    expect(labels == ["查看报告"], "download and ping links are never offered: %r" % labels)
    expect(not downloads, "no download event was started")
    expect("/files/report.pdf" not in server.paths(), "no download request was made")
    link = d.find(result, label="查看报告")
    expect(d.cmd("click", {"ref": link["ref"]}, commit=True) == {"destination": "https://fixture.example/files/report.pdf"},
           "plain same-site link still returns its destination")
    expect(not downloads, "destination handoff does not start a download by itself")
    return {"offered": labels, "downloadEvents": 0, "blockedDownloadLink": True}


def case_chinese_input(page, d, server, downloads):
    open_path(page, server, "/chinese")
    install_input_recorder(page)
    first = d.inspect()
    expect(first.get("title") == "中文页面 ABC", "title NFKC normalization: %r" % (first.get("title"),))
    expect("欢迎使用中文搜索" in first.get("text", ""), "Chinese body text is returned")
    expect("密码提醒会被过滤" not in first.get("text", ""), "sensitive Chinese line is filtered")
    search = d.find(first, kind="search")
    value = "中文关键词 🐉 测试"
    d.cmd("fill", {"ref": search["ref"], "text": value}, commit=True)
    expect(page.evaluate("document.querySelector('input[type=search]').value") == value, "Chinese/emoji input stored exactly")
    events = page.evaluate("window.__events")
    expect(events == [["input", value], ["change", value]], "Chinese input events fired once: %r" % events)
    second = d.inspect()
    expect(d.find(second, kind="search")["ref"] != search["ref"], "re-inspect gives a fresh ref after fill")
    expect(server.paths() == ["/chinese"] or server.paths() == ["/chinese", "/favicon.ico"],
           "implicit IME composition causes no requests: %r" % server.paths())
    return {"valueLength": len(value), "titleNormalized": first.get("title"), "events": len(events)}


def case_dialog_and_modal(page, d, server, downloads):
    open_path(page, server, "/dialog")
    first = d.inspect()
    disclosure = d.find(first, label="展开说明", kind="disclosure")
    link = d.find(first, label="弹窗下链接")
    position = d.cmd("click", {"ref": disclosure["ref"]}, commit=True)
    expect(isinstance(position, dict) and "x" in position, "disclosure click returns despite a native alert")
    expect(page.evaluate("window.__beforeAlert === 1 && window.__afterAlert === 1"), "native alert fired and was auto-dismissed")
    second = d.inspect()
    expect("展开后的内容" in second.get("text", ""), "disclosure opens after the alert")
    expect(d.cmd("click", {"ref": disclosure["ref"]}, commit=True) == {"error": "stale_ref"}, "ref stale after disclosure")
    page.evaluate("document.getElementById('modal').showModal()")
    modal = d.inspect()
    expect("模态弹窗内容" in modal.get("text", ""), "open modal dialog text is returned")
    labels = [e.get("label") for e in modal.get("elements", [])]
    expect("弹窗下链接" not in labels, "modal backdrop occludes underlying links: %r" % labels)
    page.evaluate("document.getElementById('modal').close()")
    after = d.inspect()
    expect("弹窗下链接" in [e.get("label") for e in after.get("elements", [])], "link returns after modal closes")
    return {"nativeAlertAutoDismissed": True, "modalTextSeen": True, "modalOccludedLink": True}


def case_stale_element_relocation(page, d, server, downloads):
    open_path(page, server, "/relocate")
    first = d.inspect()
    link = d.find(first, label="移动链接")
    search = d.find(first, kind="search")
    old_pos = d.cmd("fill", {"ref": search["ref"], "text": "先定位"})
    link_pos = d.cmd("click", {"ref": link["ref"]})
    expect("x" in old_pos and "y" in link_pos, "non-commit calls return pointer coordinates")
    page.evaluate("document.getElementById('top').style.height = '180px'")
    expect(d.cmd("fill", {"ref": search["ref"], "text": "旧位置"}, commit=True) == {"error": "stale_ref"},
           "layout shift makes the old search ref stale")
    expect(d.cmd("click", {"ref": link["ref"]}, commit=True) == {"error": "stale_ref"},
           "layout shift makes the old link ref stale")
    second = d.inspect()
    fresh_search = d.find(second, kind="search")
    new_pos = d.cmd("fill", {"ref": fresh_search["ref"], "text": "新位置"}, commit=True)
    expect("x" in new_pos and new_pos["y"] > old_pos["y"], "re-inspected coordinates follow the moved element")
    expect(page.evaluate("document.querySelector('input[type=search]').value") == "新位置", "fill succeeds on the fresh ref")
    after_fill = d.inspect()
    fresh_link = d.find(after_fill, label="移动链接")
    moved = d.cmd("click", {"ref": fresh_link["ref"]}, commit=True)
    expect(moved == {"destination": "https://fixture.example/docs/move"}, "fresh link destination resolves")
    third = d.inspect()
    removed_search = d.find(third, kind="search")
    page.evaluate("document.querySelector('input[type=search]').remove()")
    expect(d.cmd("fill", {"ref": removed_search["ref"], "text": "已删除"}, commit=True) == {"error": "stale_ref"},
           "removed element ref is stale")
    return {"relocatedY": [old_pos["y"], new_pos["y"]], "staleOnShift": True, "staleOnRemoval": True}


def case_multi_step_flow(page, d, server, downloads):
    open_path(page, server, "/multi")
    install_input_recorder(page)
    first = d.inspect()
    tab_update = d.find(first, label="更新", kind="tab")
    search = d.find(first, kind="search")
    select = d.find(first, kind="select")
    accordion = d.find(first, label="规格参数", kind="accordion")
    disclosure = d.find(first, label="更多设置", kind="disclosure")
    link = d.find(first, label="下一步", kind="link")
    # step 1: fill in Chinese without commit first, then commit
    preview = d.cmd("fill", {"ref": search["ref"], "text": "多步骤中文"})
    expect("x" in preview and page.evaluate("document.querySelector('input[type=search]').value") == "",
           "non-commit fill only moves the pointer")
    d.cmd("fill", {"ref": search["ref"], "text": "多步骤中文"}, commit=True)
    expect(page.evaluate("document.querySelector('input[type=search]').value") == "多步骤中文", "fill committed")
    # step 2: select on a freshly inspected ref (commit invalidated earlier refs)
    current = d.inspect()
    select = d.find(current, kind="select")
    d.cmd("select_option", {"ref": select["ref"], "values": ["最新"]}, commit=True)
    expect(page.evaluate("document.querySelector('select').selectedIndex") == 1, "select committed")
    # step 3: tab switch exposes the second panel and its rows
    current = d.inspect()
    tab_update = d.find(current, label="更新", kind="tab")
    d.cmd("click", {"ref": tab_update["ref"]}, commit=True)
    expect(d.cmd("click", {"ref": tab_update["ref"]}, commit=True) == {"error": "stale_ref"}, "tab ref stale after commit")
    after_tab = d.inspect()
    expect("更新内容" in after_tab.get("text", "") and "简介内容" not in after_tab.get("text", ""), "tab switched")
    rows = d.inspect(kind="rows")
    expect(["v2", "稳定版"] in rows.get("rows", []), "row query returns the data row: %r" % rows.get("rows"))
    # step 4: accordion (the tab ref was invalidated by the tab commit above)
    current = d.inspect()
    d.cmd("click", {"ref": d.find(current, label="规格参数", kind="accordion")["ref"]}, commit=True)
    expect("处理器 M4" in d.inspect().get("text", ""), "accordion reveals its section")
    # step 5: disclosure
    current = d.inspect()
    d.cmd("click", {"ref": d.find(current, label="更多设置", kind="disclosure")["ref"]}, commit=True)
    after_disclosure = d.inspect()
    expect("高级选项已显示" in after_disclosure.get("text", ""), "disclosure shows text")
    # step 6: semantic query only returns matching labels
    semantic = d.inspect(kind="semantic", text="更新")
    expect(len(semantic.get("elements", [])) >= 1 and all("更新" in e.get("label", "") for e in semantic.get("elements", [])),
           "semantic query filters labels: %r" % [e.get("label") for e in semantic.get("elements", [])])
    # step 7: follow the link to a second document and finish
    current = d.inspect()
    destination = d.cmd("click", {"ref": d.find(current, label="下一步", kind="link")["ref"]}, commit=True)
    expect(destination == {"destination": "https://fixture.example/step2"}, "multi-step link destination")
    page.goto(destination["destination"])
    step2 = d.inspect()
    expect("第二步完成" in step2.get("text", ""), "second document loads")
    end = d.cmd("click", {"ref": d.find(step2, label="结束", kind="link")["ref"]}, commit=True)
    expect(end == {"destination": "https://fixture.example/docs/end"}, "final link destination")
    return {"steps": 7, "rowsReturned": rows.get("rows"), "semanticLabels": [e.get("label") for e in semantic.get("elements", [])]}


def case_protected_page_handback(page, d, server, downloads):
    open_path(page, server, "/protected")
    expect(d.inspect() == {"error": "protected_page"}, "password form is protected")
    open_path(page, server, "/protected-captcha")
    expect(d.inspect() == {"error": "protected_page"}, "captcha-labelled field is protected")
    open_path(page, server, "/editor")
    editor = d.inspect()
    expect("公开正文" in editor.get("text", ""), "public text on the editor page is readable")
    expect("EDITOR-PRIVATE-TEXT" not in json.dumps(editor, ensure_ascii=False), "contenteditable content is hidden")
    handback_editor = d.cmd("inspect", {}, handback=True)
    expect(handback_editor == {"error": "protected_page"}, "handback refuses an editor session")
    open_path(page, server, "/handback")
    before = d.inspect()
    expect(page.evaluate("document.querySelector('input[type=search]').value") == "私人搜索词", "prefilled search exists")
    expect(page.evaluate("document.querySelector('select').selectedIndex") == 1, "preselected option exists")
    page.evaluate("window.__bunnyPage.refs.clear()")
    handback = page.evaluate(d.script, {"epoch": 900, "action": "inspect", "input": {}, "commit": False, "handback": True})
    handback_text = handback.get("text", "")
    expect("公开页面" in handback_text and "私人搜索词" not in handback_text,
           "handback returns only public text: %r" % (handback_text,))
    expect(page.evaluate("document.querySelector('input[type=search]').value") == "", "handback clears search text")
    expect(page.evaluate("document.querySelector('select').selectedIndex") == -1, "handback clears select choice")
    return {"passwordProtected": True, "captchaProtected": True, "editorHidden": True, "handbackCleared": True}


CASES = [
    ("dynamic_dom_invalidation", case_dynamic_dom),
    ("async_loading_wait", case_async_loading_wait),
    ("form_submit_boundaries", case_form_submit_boundaries),
    ("select_dropdown", case_select_dropdown),
    ("iframe_isolation", case_iframe_isolation),
    ("shadow_dom_isolation", case_shadow_dom_isolation),
    ("infinite_scroll", case_infinite_scroll),
    ("link_navigation_guard", case_link_navigation_guard),
    ("download_guard", case_download_guard),
    ("chinese_input", case_chinese_input),
    ("dialog_and_modal", case_dialog_and_modal),
    ("stale_element_relocation", case_stale_element_relocation),
    ("multi_step_flow", case_multi_step_flow),
    ("protected_page_handback", case_protected_page_handback),
]


def find_asset():
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "dsh-go/app/android/app/src/bunny/assets/bunny-browser.js"
        if candidate.is_file():
            return parent, candidate
    raise SystemExit("bunny-browser.js not found above " + str(here))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--json-out", default="")
    args = parser.parse_args()
    repo_root, asset = find_asset()
    script = asset.read_text(encoding="utf-8")
    results = []
    started = time.time()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"), headless=True, args=["--no-sandbox"])
        try:
            for name, fn in CASES:
                server = FixtureServer()
                context = browser.new_context(viewport=VIEWPORT, service_workers="block", ignore_https_errors=True)
                context.route("**/*", server.handle)
                page = context.new_page()
                page.set_default_timeout(4000)
                downloads = []
                page.on("download", lambda download: downloads.append(download.suggested_filename))
                case_started = time.time()
                ok = True
                error = None
                details = None
                try:
                    details = fn(page, Driver(page, script), server, downloads)
                    expect(not server.violations, "case attempted external network: %r" % server.violations)
                    expect(not downloads, "case started an unexpected download: %r" % downloads)
                except Exception:
                    ok = False
                    error = traceback.format_exc(limit=4)
                finally:
                    case_ms = int((time.time() - case_started) * 1000)
                    try:
                        page.close()
                    except Exception:
                        pass
                    context.close()
                results.append({
                    "name": name, "ok": ok, "ms": case_ms, "details": details, "error": error,
                    "requests": server.paths(),
                })
            chromium_version = browser.version
        finally:
            browser.close()
    totals = {
        "cases": len(results),
        "passed": sum(1 for item in results if item["ok"]),
        "failed": sum(1 for item in results if not item["ok"]),
    }
    report = {
        "schemaVersion": 2,
        "suite": "v2-browser-fixtures",
        "scope": "Local headless Chromium + production APK-owned bunny-browser.js asset. Self-built pages served only through Playwright route interception for https://fixture.example. No Android WebView device claim; the APK additionally applies CSP (script-src/frame-src/form-action none).",
        "chromium": chromium_version,
        "asset": str(asset.relative_to(repo_root)),
        "assetBytes": len(script.encode("utf-8")),
        "viewport": VIEWPORT,
        "wallMs": int((time.time() - started) * 1000),
        "ok": totals["failed"] == 0 and totals["cases"] == len(CASES),
        "totals": totals,
        "cases": results,
    }
    if args.json_out:
        target = Path(args.json_out)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    sys.stdout.write(json.dumps(report, ensure_ascii=False))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
