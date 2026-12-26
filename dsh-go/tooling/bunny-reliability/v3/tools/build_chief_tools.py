#!/usr/bin/env python3
"""Build chief-tools.json: official 39-tool snapshot vs mobile (bf0c346) tool roster."""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from parse_snapshot import parse

OFFICIAL_SHA = "83d6ef829e74471eef2ab0adfac9fad361c71967"
MOBILE_SHA = "bf0c346062fe278a0be7203ca86ef613ccc5e0c8"
DEFAULT_SNAPSHOT = "/workspace/v3-src/official/minimax-code-83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/prompt-snapshots/bunny-main-conversation.md"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "..", "..", "docs", "research", "bunny-deep-audit-v3", "chief-tools.json")

def main():
    snapshot = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_SNAPSHOT
    tools = parse(snapshot)
    gated_official = [
        {
            "name": "assignment_claim_verdict",
            "gating": "bunny.verdictGate === true",
            "contractLine": None,
            "evidence": "packages/agent-tools/src/desktop/local-assignment-tools.ts:131-135,361,510-515; packages/local-runtime-v2/src/service/assignment/verdict/verdict-gate.ts:51",
            "note": "Fast snapshot was rendered with verdictGate off, so it is absent from the 39 tools; mobile keeps it always visible."
        },
        {
            "name": "remember",
            "gating": "bunny.memory.enabled === true",
            "contractLine": None,
            "evidence": "packages/config/src/bunny-config.ts:482-491; packages/local-runtime-v2/src/service/bunny/memory/remember.tool.ts; packages/local-runtime-v2/src/service/bunny/bunny-prompt.ts:28-30",
            "note": "Fast snapshot was rendered with memory off; mobile gates remember on notes.enabled (bunny-actions.mjs:200-204)."
        },
        {
            "name": "assignment_create.review_of",
            "gating": "bunny.verdictGate === true (rejected when off)",
            "contractLine": None,
            "evidence": "packages/agent-tools/src/desktop/local-assignment-tools.ts:131-135,510-515,558-563",
            "note": "When verdictGate is off a raw review_of call is rejected with guidance to use verifier/explore sub-agent instead."
        }
    ]
    added_note = {
        "task": "Visible because helperAgents default is on (bunny-config.ts:499-505); restricted to explore/verifier by local-turn-tool-authority.ts:236-258.",
        "skill": "Present even though skills catalog is empty in the snapshot fixed input; catalog layer is compose-system-prompt.ts:69 / planSkillCatalog local-agent-config-builder.ts:464-495.",
        "assignment_create": "When verdictGate is on it also accepts review_of={session_id,report_key?}; default off in this snapshot.",
    }
    off_tools = []
    for t in tools:
        item = {
            "name": t["name"],
            "lineStart": t["lineStart"],
            "lineEnd": t["lineEnd"],
            "required": t["required"],
            "properties": t["properties"],
            "descriptionFirstLine": t["descriptionFirstLine"],
        }
        if t["name"] in added_note:
            item["note"] = added_note[t["name"]]
        off_tools.append(item)

    mobile_tools = [
        # role: assistant-visible in main chat (chief=true); source: file:line
        {"name": "bunny_task_space_list", "source": "dsh-go/tooling/android-node-probe/bunny-coordinator.mjs", "line": 43, "group": "coordinator", "note": "spec suffix space_list (specs:7-13)"},
        {"name": "bunny_task_space_get", "source": "dsh-go/tooling/android-node-probe/bunny-coordinator.mjs", "line": 43, "group": "coordinator"},
        {"name": "bunny_task_space_create", "source": "dsh-go/tooling/android-node-probe/bunny-coordinator.mjs", "line": 43, "group": "coordinator", "risk": "sensitive"},
        {"name": "bunny_task_space_update", "source": "dsh-go/tooling/android-node-probe/bunny-coordinator.mjs", "line": 43, "group": "coordinator", "risk": "sensitive"},
        {"name": "bunny_task_space_context_read", "source": "dsh-go/tooling/android-node-probe/bunny-coordinator.mjs", "line": 43, "group": "coordinator"},
        {"name": "bunny_task_space_context_write", "source": "dsh-go/tooling/android-node-probe/bunny-coordinator.mjs", "line": 43, "group": "coordinator", "risk": "sensitive"},
        {"name": "bunny_task_model_list", "source": "dsh-go/tooling/android-node-probe/bunny-coordinator.mjs", "line": 43, "group": "coordinator"},
        {"name": "bunny_task_model_set", "source": "dsh-go/tooling/android-node-probe/bunny-coordinator.mjs", "line": 43, "group": "coordinator", "risk": "sensitive"},
        {"name": "send_to_user", "source": "dsh-go/tooling/android-node-probe/bunny-chief.mjs", "line": 22, "group": "chief"},
        {"name": "media_description_search", "source": "dsh-go/tooling/android-node-probe/bunny-chief.mjs", "line": 24, "group": "chief"},
        {"name": "assignment_replan", "source": "dsh-go/tooling/android-node-probe/bunny-chief.mjs", "line": 25, "group": "chief", "risk": "sensitive"},
        {"name": "session_send", "source": "dsh-go/tooling/android-node-probe/bunny-chief.mjs", "line": 26, "group": "chief"},
        {"name": "assignment_create", "source": "dsh-go/tooling/android-node-probe/bunny-chief.mjs", "line": 28, "group": "chief", "requires": ["model", "not-greeting", "worker-model"]},
        {"name": "session_list", "source": "dsh-go/tooling/android-node-probe/bunny-chief.mjs", "line": 31, "group": "chief"},
        {"name": "session_get", "source": "dsh-go/tooling/android-node-probe/bunny-chief.mjs", "line": 32, "group": "chief"},
        {"name": "session_messages", "source": "dsh-go/tooling/android-node-probe/bunny-chief.mjs", "line": 33, "group": "chief"},
        {"name": "assignment_send", "source": "dsh-go/tooling/android-node-probe/bunny-chief.mjs", "line": 35, "group": "chief", "risk": "sensitive"},
        {"name": "assignment_stop", "source": "dsh-go/tooling/android-node-probe/bunny-chief.mjs", "line": 36, "group": "chief", "risk": "sensitive"},
        {"name": "assignment_cancel", "source": "dsh-go/tooling/android-node-probe/bunny-chief.mjs", "line": 37, "group": "chief", "risk": "sensitive"},
        {"name": "assignment_claim_verdict", "source": "dsh-go/tooling/android-node-probe/bunny-chief.mjs", "line": 38, "group": "chief"},
        {"name": "assignment_summary", "source": "dsh-go/tooling/android-node-probe/bunny-chief.mjs", "line": 39, "group": "chief", "risk": "sensitive"},
        {"name": "ask_user", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 50, "group": "registry"},
        {"name": "run_code", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 63, "group": "registry"},
        {"name": "deliver_file", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 73, "group": "deliverables"},
        {"name": "list_deliverables", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 82, "group": "deliverables"},
        {"name": "search_files", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 91, "group": "deliverables"},
        {"name": "read_deliverable", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 100, "group": "deliverables"},
        {"name": "edit_deliverable", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 109, "group": "deliverables"},
        {"name": "rename_deliverable", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 118, "group": "deliverables"},
        {"name": "move_deliverable", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 127, "group": "deliverables"},
        {"name": "rename_folder", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 136, "group": "deliverables"},
        {"name": "move_folder", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 145, "group": "deliverables"},
        {"name": "delete_deliverable", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 154, "group": "deliverables"},
        {"name": "delete_folder", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 163, "group": "deliverables"},
        {"name": "list_attachments", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 172, "group": "attachments"},
        {"name": "read_attachment", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 181, "group": "attachments"},
        {"name": "read", "source": "dsh-go/tooling/android-node-probe/bunny-file-tools.mjs", "line": 20, "group": "virtual-fs"},
        {"name": "write", "source": "dsh-go/tooling/android-node-probe/bunny-file-tools.mjs", "line": 22, "group": "virtual-fs"},
        {"name": "edit", "source": "dsh-go/tooling/android-node-probe/bunny-file-tools.mjs", "line": 24, "group": "virtual-fs"},
        {"name": "grep", "source": "dsh-go/tooling/android-node-probe/bunny-file-tools.mjs", "line": 26, "group": "virtual-fs"},
        {"name": "glob", "source": "dsh-go/tooling/android-node-probe/bunny-file-tools.mjs", "line": 29, "group": "virtual-fs"},
        {"name": "web_search", "source": "dsh-go/tooling/android-node-probe/bunny-web-tools.mjs", "line": 13, "group": "web"},
        {"name": "web_fetch", "source": "dsh-go/tooling/android-node-probe/bunny-web-tools.mjs", "line": 15, "group": "web"},
        {"name": "mmx", "source": "dsh-go/tooling/android-node-probe/bunny-mmx.mjs", "line": 8, "group": "android-extra"},
        {"name": "browser", "source": "dsh-go/tooling/android-node-probe/bunny-browser.mjs", "line": 6, "group": "android-extra"},
        {"name": "skill", "source": "dsh-go/tooling/android-node-probe/bunny-browser.mjs", "line": 6, "group": "android-extra", "note": "skillTool or mobileSkills.tool, injected when browser/skills available"},
        {"name": "phone_flow", "source": "dsh-go/tooling/android-node-probe/bunny-phone.mjs", "line": None, "group": "android-extra"},
        {"name": "ubuntu_*", "source": "dsh-go/tooling/android-node-probe/bunny-ubuntu-runtime.mjs", "line": 8, "group": "android-extra", "note": "names come from ubuntuNames; dynamic"},
        {"name": "remote MCP tools", "source": "dsh-go/tooling/android-node-probe/bunny-mcp-catalog.mjs", "line": 37, "group": "android-extra", "note": "dynamic via remoteTools"},
        {"name": "cron_read", "source": "dsh-go/tooling/android-node-probe/bunny-cron-tools.mjs", "line": 17, "group": "schedules"},
        {"name": "cron_create", "source": "dsh-go/tooling/android-node-probe/bunny-cron-tools.mjs", "line": 19, "group": "schedules", "risk": "sensitive"},
        {"name": "cron_update", "source": "dsh-go/tooling/android-node-probe/bunny-cron-tools.mjs", "line": 22, "group": "schedules"},
        {"name": "cron_delete", "source": "dsh-go/tooling/android-node-probe/bunny-cron-tools.mjs", "line": 24, "group": "schedules", "risk": "destructive"},
        {"name": "self_reminder", "source": "dsh-go/tooling/android-node-probe/bunny-cron-tools.mjs", "line": 25, "group": "schedules", "risk": "sensitive"},
        {"name": "remember", "source": "dsh-go/runtime/minimax-bot-host/bunny-notes.mjs", "line": 9, "group": "notes", "risk": "sensitive", "gate": "notes.enabled === true (visibleTool bunny-actions.mjs:200-204)"},
        {"name": "work_ledger", "source": "dsh-go/runtime/minimax-bot-host/bunny-notes.mjs", "line": 9, "group": "notes", "risk": "sensitive", "gate": "notes object present"},
        {"name": "conversation_search", "source": "dsh-go/runtime/minimax-bot-host/bunny-history.mjs", "line": 12, "group": "history", "gate": "recall present"},
        {"name": "conversation_read", "source": "dsh-go/runtime/minimax-bot-host/bunny-history.mjs", "line": 12, "group": "history", "gate": "recall present"},
        {"name": "task", "source": "dsh-go/tooling/android-node-probe/bunny-evidence.mjs", "line": 118, "group": "helpers", "note": "runtime-injected when helper limit > 0; main chat agent_name only explore/verifier"},
        {"name": "task_query", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 2414, "group": "helpers"},
        {"name": "task_stop", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 2416, "group": "helpers"},
        {"name": "task_append", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 2421, "group": "helpers"},
        {"name": "task_output", "source": "dsh-go/tooling/android-node-probe/bunny-actions.mjs", "line": 2426, "group": "helpers"},
    ]

    off_names = [t["name"] for t in tools]
    mob_names = [t["name"] for t in mobile_tools]
    official_gated_names = ["assignment_claim_verdict", "remember"]
    only_official = [n for n in off_names if n not in mob_names]
    only_mobile = [n for n in mob_names if n not in off_names and n not in official_gated_names
                   and not n.startswith("ubuntu_") and n not in ("remote MCP tools",)]

    same_name = [n for n in off_names if n in mob_names]
    contract_diffs = {
        "assignment_create": "official required title/content/done_when/user_words + attachments/project/space/worktree/agent_name/request_id/takes_over/computer_use; mobile required prompt + review_of/takes_over/purpose/space_id/depends_on/done_when/doneWhen (see 04 C-G16)",
        "assignment_send": "official required session_id/content/reason + attachments/next_turn/computer_use; mobile sessionId/text/fileIds (see 04 C-G16)",
        "assignment_summary": "official items[{session_id,summary,deliverables?,user_asked_recheck?}]; mobile items[{session_id,summary,user_asked_recheck?}] adapted to internal sessionId/summary/user_asked_recheck (see 04 C-G16)",
        "send_to_user": "content (string | string[]), quote_question, end_turn; mobile content string[1..6] + end_turn, no quote_question (see 04 C-G18)",
        "cron_create": "official cron_name/prompt/session required + space/agent_name/schedule/after/at/timezone/enabled/model/project; mobile cron_name/prompt/kind required + timing/session{mode:new} (see 04 C-G15)",
        "cron_update": "official cron_id + same timing fields; mobile cron_id + fields incl. enabled only (see 04 C-G15)",
        "self_reminder": "official {action,delay_seconds,prompt}; mobile {action,on_success,success_marker,delay_seconds,prompt} with HTTPS status URL restriction (see 04 C-G15)",
        "read": "official real local filesystem; mobile virtual /deliverables and /attachments (MOBILE_ADAPTED)",
        "write": "official real local filesystem; mobile virtual /deliverables (MOBILE_ADAPTED)",
        "edit": "official real local filesystem; mobile delivered-file exact replace with version (MOBILE_ADAPTED)",
        "grep": "official workspace search; mobile RE2 search over /deliverables and /attachments (MOBILE_ADAPTED)",
        "glob": "official workspace search; mobile virtual paths only (MOBILE_ADAPTED)",
        "task": "official desktop task tool; mobile main-chat helper tool explore/verifier only, runtime injected",
        "conversation_search": "official query/since/until/space/task/role/cursor; mobile query/since/until/role/space/task/cursor (same property set; implementation differs; see 04 C-G09)",
        "conversation_read": "official message_id/around/offset; mobile message_id/around/offset (same property set)",
    }
    out = {
        "schema": "bunny-deep-audit-v3/chief-tools/v1",
        "auditDate": "2026-12-27",
        "official": {
            "repo": "MiniMax-AI/minimax-code",
            "sha": OFFICIAL_SHA,
            "snapshotPath": "packages/local-runtime-v2/prompt-snapshots/bunny-main-conversation.md",
            "snapshotFixedInput": {
                "model": "minimax/MiniMax-M3",
                "contextWindow": 200000,
                "switches": {"helperAgents": "on (default)", "memory": "off (default)", "verdictGate": "off (default)"},
                "skills": "empty", "mcp": "empty", "plugins": "empty", "computerUse": "off", "ptc": "off",
                "nonFirstTurn": "state block / wake lines are injected as messages and are not in this snapshot"
            },
            "toolCount": len(tools),
            "systemPromptSha256": "fc134efd90a0e217f87c16600d08a3528adb6e2317b6c9d76502d1c5b8994227",
            "toolsSha256": "019ebd855770672014740940ea277df7c55ab10088d23ec8095f7bae0639529e",
            "tools": off_tools,
            "gatedToolsNotInSnapshot": gated_official,
            "registrationAndGating": {
                "catalogBuilder": "packages/harness/src/agent-host/assembly/local-turn-tool-catalog.ts:518 (task-child blocking 878,1049)",
                "authority": "packages/harness/src/agent-host/assembly/local-turn-tool-authority.ts:24-38 COORDINATOR_ONLY, 47-65 DROPPED, 67-80 HIDDEN, 174 shapeCoordinatorTools, 220 isOperatorTool, 236 restrictTaskToHelperAgents",
                "assignmentTools": "packages/agent-tools/src/desktop/local-assignment-tools.ts:506",
                "nativeTools": "packages/local-runtime/src/api/local-native-tools.ts:67,262,286",
                "operatorToolsBlockedOnMain": "browser / phone / computer_use (bunny/agent.md:14; local-turn-tool-authority.ts:190-195,220-230)"
            }
        },
        "mobile": {
            "repo": "Wzdhehe/minimax-bot-android",
            "sha": MOBILE_SHA,
            "branch": "feat/t-plugins",
            "target": "Bunny Preview self-developed host: dsh-go/tooling/android-node-probe/bunny-*.mjs + dsh-go/runtime/minimax-bot-host/bunny-*.mjs",
            "productForkPinNote": "mcode-webui/minimax-code@97818b2 has no bunny files and no assignment_create (see 04 C-G19)",
            "registry": {
                "file": "dsh-go/tooling/android-node-probe/bunny-actions.mjs",
                "line": 44,
                "filterFunctions": {
                    "visibleTool": "bunny-actions.mjs:200-204",
                    "toolsForBudget": "bunny-actions.mjs:210-214",
                    "toolsForRequest": "bunny-actions.mjs:216-233",
                    "toolCatalog": "bunny-actions.mjs:235-260",
                    "APPROVAL_ACTIONS": "bunny-actions.mjs:194-198"
                },
                "gating": {
                    "chiefOnly": "toolsForRequest: (chief || tool.name==='assignment_create' || !isChief(tool.name)); assignment_create is visible in non-chief with reduced schema {prompt, done_when}",
                    "historyTools": "visible only when recall is present",
                    "remember": "visible only when notes.enabled === true",
                    "work_ledger": "visible only when notes object present",
                    "assistantRequires": "worker-model / current-attachment / model / not-greeting flags",
                    "runtimeAdded": "task/task_query/task_stop/task_append/task_output (bunny-actions.mjs:2400-2435), browser/phone/skill/ubuntu tools by runtime capability"
                }
            },
            "tools": mobile_tools,
            "toolsCountNote": "name list includes dynamic groups (ubuntu_*, remote MCP) and runtime-injected helper tools; count varies by request"
        },
        "comparison": {
            "onlyOfficial": only_official,
            "onlyMobile": only_mobile,
            "sameName": same_name,
            "officialGatedButMobileAlwaysVisible": ["assignment_claim_verdict", "remember (mobile gates on notes.enabled)"],
            "sameNameDifferentContract": contract_diffs,
            "officialBuiltinNotInSnapshot": ["task_append (packages/harness/.../builtin-defs.ts:398; not in 39-tool snapshot; mobile runtime adds it)"],
            "notes": [
                "Official names in snapshot are desktop tool names; mobile adapts read/write/edit/grep/glob to a virtual filesystem and adds deliverables/attachments/browser/phone/mmx/ubuntu/run_code tools.",
                "Official snapshot shows no session_list/session_get/session_messages; mobile exposes them (see 04 C-G09).",
                "Official working_state vs mobile work_ledger: see 04 C-G05.",
                "Official assignment_claim_verdict/remember are config-gated; official snapshot was rendered with both gates off."
            ]
        }
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print("wrote", os.path.abspath(OUT), "tools:", len(tools))
    print("onlyOfficial:", only_official)
    print("onlyMobile:", only_mobile)

if __name__ == "__main__":
    main()
