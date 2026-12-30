# SPDX-License-Identifier: AGPL-3.0-only
"""Generate differential tests ONLY in an isolated git archive of dsh-go/app."""
import pathlib
import subprocess
import sys

base = "2335517184bbb50ae05b49c20772f4c023c64792"
qa = "38ea8c4e64d1533ac29b2c55ca507e348037ae5a"
app = pathlib.Path(sys.argv[1]).resolve()
if any((p / ".git").exists() for p in [app, *app.parents]):
    raise SystemExit("requires a disposable archive outside Git")
head = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
print("product", head, "reference", base, "QA", qa)
lib = app / "lib/bunny"
for name in ["task_detail", "task_rows", "task_activity", "tasks", "v16_sequence"]:
    file = f"bunny_{name}.dart"
    if (lib / file).read_bytes() != (pathlib.Path("dsh-go/app/lib/bunny") / file).read_bytes():
        raise SystemExit(f"fixture product mismatch: {file}")
tests = app / "test/v16fixture"
tests.mkdir()
# Node allocations count path copies including rebalancing, not heap bytes.
tree = lib / "bunny_v16_sequence.dart"
needle = "height = 1 + max(left?.height ?? 0, right?.height ?? 0);"
assert tree.read_text().count(needle) == 1
tree.write_text(tree.read_text().replace(needle, needle[:-1] + " { v16Nodes++; }") + "\nint v16Nodes=0;\n")



def show(name):
    return subprocess.check_output(["git", "show", name], text=True)


def old(name):
    return show(f"{base}:dsh-go/app/lib/bunny/bunny_task_{name}.dart")


def extend(name, text):
    with (lib / f"bunny_task{name}.dart").open("a") as f:
        f.write("\n" + text)


# Keep the V15 reducer independent even if the production fold changes.
source = show(f"{base}:dsh-go/app/lib/bunny/bunny_tasks.dart")
source = source[source.index("class _Draft"):source.index("/// Validates a task detail")]
for symbol in ["_Draft", "_StageDraft", "_ToolDraft", "bunnyBuildTaskTimeline"]:
    source = source.replace(symbol, symbol + "V15")
extend("s", source)
rows = old("rows").split("part of 'bunny_task_detail.dart';")[1]
activity = old("activity")
rows += activity[activity.index("List<List<Bunny"):activity.index("bool _activity")]
extend("_rows", rows.replace("_TaskRow", "_LegacyRow") + """
// Count complete plan generation in both branches, excluding comparisons.
class V16Bench {
  final timeline = _TaskTimeline();
  int notices = 0;
  V16Bench(){timeline.addListener(() => notices++);}
  int append(List<BunnyData> events, [BunnyData? live]){
    timeline.update(events,live);
    return _TaskRows(timeline.index,timeline.display,timeline.value,null).length;
  }
  int get writes=>timeline.index.writes;
  int get fallbacks=>timeline.projection.fullRebuildFallbacks;
  int get changed=>timeline.projection.changed.length;
  int legacy(List<BunnyData> events,[BunnyData? live]){
    final items=bunnyBuildTaskTimelineV15([...events,?live]);
    return _LegacyRows(items,null).rows.length;
  }
  void verify(String? focus){
    final index=timeline.index;
    final plan=_TaskRows(index,timeline.display,timeline.value,focus);
    final old=_LegacyRows(timeline.value,focus);
    if(old.rows.length!=plan.length || old.marks.length!=index.marks.length)throw StateError('size');
    for(final mark in old.marks.values){
      final now=index.marks[mark.id];
      if(now?.createdAtMs!=mark.createdAtMs || now?.previousMs!=mark.previousMs)throw StateError('time');
    }
    for(int i=0;i<plan.length;i++){
      final a=plan[i], b=old.rows[i];
      if(a.key!=b.key || plan.position(b.key)!=i || a.file?.seq!=b.file?.seq ||
        a.activity?.entries.length!=b.activity?.length)throw StateError('row $i');
      if(b.activity!=null){
        for(int j=0;j<b.activity!.length;j++){
          if(!identical(a.activity!.entries[j],b.activity![j]))throw StateError('group');
        }
      }
    }
    for(final m in old.byEvent.entries){
      if(index.byEvent[m.key]?.key!=m.value.key)throw StateError('event');
    }
    for(final m in old.byMessage.entries){
      if(index.byMessage[m.key]?.key!=m.value.key)throw StateError('message');
    }
  }
}
""")
for name in ["support", "oracle_test", "widget_contract_test"]:
    text = show(f"{qa}:dsh-go/tooling/bunny-reliability/v16-telegram/flutter/v16_{name}.dart")
    if name == "oracle_test":
        text = text.replace("V16IncrementalTimeline()", "BunnyTaskProjection()")
        text = text.replace("bunnyBuildTaskTimeline(", "bunnyBuildTaskTimelineV15(")
        text = text.replace("import 'dart:convert';", """import 'dart:convert';
import 'package:dsh_app/bunny/bunny_task_detail.dart';""")
        text = text.replace("final gen = V16RandomSequence", "final bench=V16Bench(); final gen = V16RandomSequence")
        text = text.replace("inc.append(batch);", """inc.append(batch);
        bench.append(batch);
        bench.verify(null);
        bench.verify(inc.requests.firstOrNull);""")
    (tests / f"v16_{name}.dart").write_text(text)

(tests / "v16_compare_test.dart").write_text("""
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:dsh_app/bunny/bunny_activity.dart';
import 'package:dsh_app/bunny/bunny_v16_sequence.dart';
import 'package:flutter_test/flutter_test.dart';
import 'v16_support.dart';

void main(){
  test('loaded timeline including marks and row positions',(){
    for(final n in [1000,10000,50000]){
      final events=V16EventStream(seed:20261230).take(n);
      for(final k in [1,8,10]){
        final old=<int>[],fast=<int>[];
        final counter=V16WorkCounter();
        final counted=v16CountingEvents(events,counter);
        final batch=[for(int j=1;j<=k;j++)v16AssistantMessage(n+j,'added')];
        final all=[...events,...batch];
        for(int run=-2;run<5;run++){
          final bench=V16Bench();
          bench.append(run==-2?counted:events);
          final w=bench.writes;
          final before=counter.total;
          v16Nodes=0;
          final timer=Stopwatch()..start();
          final size=bench.append(batch);
          bunnyTaskActivity(bench.timeline.projection.events);
          timer.stop();
          if(run>=0)fast.add(timer.elapsedMicroseconds);
          expect(bench.notices,2);
          expect(bench.fallbacks,0);
          expect(bench.writes-w,k);
          expect(bench.changed,k);
          expect(v16Nodes, inInclusiveRange(k,64*k));
          timer..reset()..start();
          final full=bench.legacy(all);
          bunnyTaskActivity(all);
          timer.stop();
          if(run>=0)old.add(timer.elapsedMicroseconds);
          expect(size,full);
          if(run==-2){
            final delta=counter.total-before;
            final items=bench.timeline.value.length;
            final raw=[...counted,...batch];
            final start=counter.total;
            bench.legacy(raw);
            bunnyTaskActivity(raw);
            print('work $n+$k reads=${counter.total-start}/$delta nodes=$v16Nodes items=$items/$k rows=$size/${bench.writes-w}');
            bench.verify(null);
          }
        }
        old.sort();fast.sort();
        print('us $n+$k legacy=$old incremental=$fast');
      }
    }
  },timeout:const Timeout(Duration(minutes:10)));
  test('one giant activity group, overlay and delayed old file',(){
    final bench=V16Bench();
    final events=[v16ToolStarted(1,'a'),for(int i=2;i<=10000;i++)v16Thinking(i,'step',step:i)];
    bench.append(events);
    final live=v16Thinking(10001,'live',step:10001)..remove('createdAtMs');
    bench.append([],live);
    expect(bench.timeline.projection.events.length,10000);
    bench.verify(null);
    bench.append([v16Thinking(10001,'done',step:10001),v16ToolFinished(10002,'a'),
      v16Event(10003,'artifact.delivered',{'toolCallId':'a','name':'a.txt'})]);
    bench.verify(null);
    expect(bench.notices,3);
    expect(bench.fallbacks,0);
  });
}
""")

# Optional probe on another disposable archive. Keep all original asserts.
if "--probe" in sys.argv:
    path = "dsh-go/tooling/bunny-reliability/v16-telegram"
    (tests / "v16_widget_probe_test.dart").write_text(show(f"{qa}:{path}/flutter/v16_widget_probe_test.dart"))
    patch = show(f"{qa}:{path}/instrumentation/detail-probe.patch")
    diag = patch.split("+++ b/lib/bunny/v16_diag.dart")[1].splitlines()
    (lib / "v16_diag.dart").write_text("".join(line[1:] + "\n" for line in diag if line.startswith("+")))
    detail = lib / "bunny_task_detail.dart"
    text = "import 'v16_diag.dart';\n" + detail.read_text()
    for token, code in [
        ("_cursor = parsed['nextCursor']", "v16Bump('updateTailCalls');"),
        ("_taskActivity = bunnyTaskActivity(_events)", """
          v16Bump('rebuildTimelineCalls');
          v16Bump('buildInputEvents',_events.length+(_live==null?0:1));
          v16Bump('actualBatch',batch?.length??_events.length);
          v16Bump('taskActivityCalls');"""),
        ("_polling = true;", "v16Bump('refreshTailCalls');"),
        ("if (delta) {", "if(!changed)v16Bump('refreshNoChangePolls');if(delta)v16Bump('liveDeltaPolls');"),
        ("final atBottom = _atBottom;", "v16Bump('refreshChangedPolls');"),
        ("final items = _timeline.value;", "v16Bump('detailBuilds');"),
        ("if (index < prefix.length)", "v16Bump('itemBuilderCalls');"),
        ("final prefix = <Widget>[", """if(!identical(previous,plan)){
          v16Bump('taskRowsBuilt');v16Bump('taskRowsCount',plan.length);
          v16Bump('timelineItemCount',items.length);}"""),
    ]:
        assert text.count(token) == 1, token
        text = text.replace(token, code + "\n" + token)
    detail.write_text(text)
    activity = lib / "bunny_task_activity.dart"
    text = activity.read_text().replace("_TaskTimeline() : super(const []);", """_TaskTimeline() : super(const []){
      addListener(()=>v16Bump('timelineValueNotifications'));
      live.addListener(()=>v16Bump('liveNotifications'));
    }""")
    activity.write_text(text)
