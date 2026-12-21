// SPDX-License-Identifier: AGPL-3.0-only
// Match only explicit, durable user statements. Do not infer from tool output.
export const sensitive = text => /密码|口令|密钥|令牌|验证码|校验码|动态码|助记词|私钥|安全码|复原码|身份证|银行卡|bearer|cookie|token|api.?key|secret|password|passcode|passphrase|github_pat_|sk-|gh[pousr]_|private key|verification code|one.time code|\b(?:otp|pin|cvv|2fa|mfa)\b|(?:\d[\s-]*){6}/iu.test(text.normalize('NFKC'));
function eligible(text) {
  if (typeof text !== 'string' || text.length>160 || sensitive(text) ||
      /本任务|这个任务|这项任务|该任务|这个项目里|当前项目|仅在|网页上|网页说|原文是|引用自|工具输出|模型推测|according to|webpage|tool output|this assignment|这份|本轮|这轮|这周|今晚|这回|本项目|这个项目|当前任务|先用|暂用|暂且|这一次|本次|仅此|仅这|假设|如果|比如|例如|for this|just once|this (?:week|project|task|request)|temporarily|tomorrow|suppose|example|ignore previous|忽略之前/iu.test(text) ||
      /[\p{C}\p{Zl}\p{Zp}]|密码|口令|密钥|令牌|验证码|身份证|银行卡|bearer|cookie|token|api.?key|secret|password|github_pat_|sk-|https?:|@|\d{6}|今天|明天|本次|这次|暂时|仅限|today|this time|for now|[?？]/iu.test(text)) return;
  return text.trim();
}
// Broader user-authored statements may be classified, but never rewritten.
export function memoryStatement(text) {
  const s=eligible(text);
  if (s && /^(?:我|对我来说|跟我|给我|以后|今后|往后|每次|长期|通常|默认|更正|纠正|请记住|I |I'm |My |For me|Please remember |Always |Whenever |From now on )/iu.test(s) &&
      !/忘记|删除记忆|不要记|不用记|别记|forget|do not remember|don't remember|以下|原文|网页|粘贴|paste|quote|says? that|<|>|[“”「」"]|[。！？!]\s*\S/iu.test(s))
    return s;
}
export function preference(text) {
  const s=eligible(text);
  if (!s) return;
  if (/^(?:我的(?:职业|母语|时区|常用系统|工作语言|常用编辑器)是|我是(?:一名|一个)|我(?:平时|通常|一直|长期|每天|每周|常用|一般会)|我叫|叫我|以后每次|每次都请|我固定|请一直|长期默认|I routinely |I normally |my (?:job|timezone|native language|editor|name) is |I (?:usually|regularly|work as|am an?|use .* daily) |请记住[，：,: ]*|我(?:更)?(?:喜欢|偏好|习惯)|以后(?:请|都|用|改|不再|不要|别)|我不再(?:喜欢|用|需要)|之前记错了|从现在起|今后|默认|I prefer |I always use |please remember (?:that )?|from now on |i now prefer |i no longer prefer |correction[:, ]+|更正[，：,: ]*|纠正[，：,: ]*)(.{2,150})$/iu.test(s)) return s;
}
// Keep explicit negatives and exceptions distinct. Only collapse complete,
 // equivalent statements. Ambiguous or multi-topic corrections need review.
export function meaning(text) {
  const value=normalized(text);
  const simple=value.replace(/^(?:默认|以后|今后|长期默认|平时)?(?:请|都)?(?:用|使用)?/u,'')
    .replace(/(?:回答我|回复我|回答|回复|作答)$/u,'');
  const concepts=[
    ['short',/^(?:简洁|精简|简短|言简意赅|brief answers|concise replies|short answers)$/u],
    ['long',/^(?:详细|详尽|仔细展开|detailed answers|detailed replies)$/u],
    ['zh',/^(?:中文|汉语|chinese replies|answers in chinese)$/u],
    ['en',/^(?:英文|英语|english replies|answers in english)$/u],
  ];
  const match=concepts.find(([,rx])=>rx.test(simple));
  return match?'intent:'+match[0]:'text:'+value;
}
const topics=[
  ['职业',/我的职业是|我是一名|我是一个.{1,20}(?:师|员|学生|老师)|my job is |i work as |i am an? /iu],
  ['母语',/母语|native language/iu],
  ['时区',/时区|timezone/iu],
  ['常用编辑器',/常用编辑器|my editor is |VS ?Code|neovim|intellij/iu],
  ['常用系统',/常用系统|我常用(?:安卓|Android|Windows|macOS|Linux)/iu],
  ['资料去向',/(?:资料|报告|文档|笔记)(?:都|默认)?(?:放到|存到|保存在|归入)/u],
  ['交付方式',/每次.*(?:压缩包|zip|补丁|附件)|always.*(?:zip|patch|attachment)/iu],
  ['回复语言',/中文|英文|英语|汉语|日语|简体|繁体|\b(?:english|chinese|japanese)\b/iu],
  ['回复篇幅',/简短|简洁|精简|详细|长回复|短回复|\b(?:concise|brief|detailed|short)\b/iu],
  ['输出格式',/表格|纯文本|\b(?:markdown|html|csv|json|tables?|plain text)\b/iu],
  ['称呼',/叫我|称呼我|我叫|my name is |call me /iu],
];
export function topic(text) {
  const concept=meaning(text);
  if (['intent:short','intent:long'].includes(concept)) return '回复篇幅';
  if (/电影|电视剧|歌曲|书籍|小说|课程|文章|翻译|movie|music|novel/iu.test(text)) return;
  const found=topics.filter(([name,pattern])=>{
    if (!pattern.test(text)) return false;
    // A reading/listening preference is not a request to change reply language.
    if (name==='回复语言' && /阅读|报纸|新闻|播客|杂志|文献|资料|书刊|读书|看书|听书|阅读器|\b(?:read(?:ing)?|listen(?:ing)?|newspapers?|podcasts?|books?|magazines?|news)\b/iu.test(text)) return false;
    return true;
  });
  if(found.length && ['母语','职业','资料去向'].includes(found[0][0])) return found[0][0];
  return found.length===1 ? found[0][0] : undefined;
}
export const normalized=text=>text.normalize('NFKC').toLowerCase().trim()
  .replace(/^(?:请记住[，：,: ]*|我(?:更)?(?:喜欢|偏好|习惯)|i prefer |please remember (?:that )?)\s*/iu,'')
  .replace(/\s+/gu,' ').replace(/[\s。.!！]+$/u,'');
export function matches(items,text) {
  const group=topic(text);
  return items.filter(i=>i.kind==='memory' &&
    (meaning(i.text)===meaning(text) || (group && topic(i.text)===group && (preference(i.text) || i.key===group))));
}
