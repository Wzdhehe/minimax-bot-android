// SPDX-License-Identifier: AGPL-3.0-only
// Routing input comes from the user, never from report text or tool output.
const work =
  /写一份|生成|设计|分析|实现|构建|制作|修复|撰写|调研|研究|对比|比较|调查|整理|开发|跟踪|追踪|监测|项目|派发|\b(implement|build|create|design|write|research|compare|investigate|track|project|develop)\b/i;
const ongoing =
  /开发|实现|构建|制作|修复|撰写|写一份|生成.{1,30}(?:报告|文档|网页|应用)|长期|持续|跟踪|追踪|监测|项目|分别|并行|多款|[二两三四五六七八九]\s*(款|台|种|个)|\d+\s*(款|台|种|个)|\b(implement|build|develop|ongoing|track|project|multiple|two|three)\b/i;
function normalize(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^(?:请你|请|帮我|麻烦|继续|接着|之前的|上次的|please\s+)+/, '')
    .replace(
      /(?:调研|调查|对比|比较|研究|项目|分别|并行|[二两三四五六七八九\d]+[款台种个]|\b(?:research|compare|project|three|two)\b)/gi,
      '',
    )
    .replace(/(?:报价|售价|到手价)/g, '价格')
    .replace(/的(?=价格|报告|方案)/g, '')
    .replace(/[\s\p{P}]/gu, '');
}
export function directOnly(text) {
  if (typeof text !== 'string') return false;
  const t = text.trim();
  if (/不要(?:派发|创建任务|开任务)|只(?:需|要)回答|不要后台|无需派发|do not delegate/i.test(t)) return true;
  if (/调研|调查|派发|生成|制作|并行|帮我查|跟踪|修复|开发|委托|后台执行|research|delegate|build/i.test(t))
    return false;
  return /^(?:你好|您好|早安|晚安|嗨|在吗|谢谢|闲聊|聊聊天|hi|hello|thanks)[！!？?。，,.\s]*$|^(?:什么是|解释一下|现在几点|今天几号|你是谁|你叫什么|你能做什么|what is |who is |how many |[\d\s+*/=().-]+$)|(?:是什么意思|是什么|有几个|在哪里|等于几|天气怎么样|怎么读)[?？。]*$/i.test(
    t,
  );
}
export function routeProject(text, spaces, explicit, recent) {
  const available = spaces.filter((s) => s.name !== '内部空间');
  if (explicit !== undefined) {
    const project = available.find((s) => s.id === explicit);
    if (!project) throw Error('bunny_space_invalid');
    return { project };
  }
  if (
    typeof text !== 'string' ||
    directOnly(text) ||
    /不要(?:建|新建|创建|归类|派发)|无需(?:建|创建|派发)|^(?:你好|闲聊|hi\b|hello\b)/i.test(text)
  )
    return {};
  const continuing = /^(?:请)?(?:继续|接着|沿用|上次|刚才|再补|再加|下一步|continue\b|resume\b)/i.test(
    text.trim(),
  );
  if (!work.test(text) && !continuing) return {};
  const previous = available.find((p) => p.id === recent);
  const goal = normalize(text);
  if (continuing && previous && !goal) return { project: previous };
  if (goal.length < 2) return {};
  const ranked = available
    .map((project) => {
      const [g, n] = [normalize(project.goal), normalize(project.name)];
      const score =
        g === goal
          ? 4
          : n === goal
            ? 3
            : g.length >= 4 && goal.includes(g)
              ? 2
              : n.length >= 4 && goal.includes(n)
                ? 1
                : 0;
      return { project, score };
    })
    .filter((x) => x.score)
    .sort((a, b) => b.score - a.score);
  if (ranked.length) {
    if (ranked[0].score === ranked[1]?.score) {
      if (previous && ranked.some((r) => r.project === previous && r.score === ranked[0].score))
        return { project: previous };
      return { ambiguous: true };
    }
    return { project: ranked[0].project };
  }
  if (
    continuing &&
    previous &&
    !/另一个|新项目|切换|换到|新建|其他项目|another project/i.test(text) &&
    (!work.test(text) || /^(?:请)?(?:继续|接着)(?:上次|该项目|之前|原项目|刚才|完善|补充|做下去|执行)/.test(text))
  )
    return { project: previous };
  if (!ongoing.test(text) || text.length > 500 || /https?:|密码|密钥|令牌|token|password|[\p{Cc}]/iu.test(text))
    return {};
  return {
    proposal: {
      goal: text.trim(),
      name: Array.from(
        text.trim().replace(/^(?:请你|请|帮我|麻烦|分别|并行|调研|调查|对比|比较|研究)+/, '') || text.trim(),
      )
        .slice(0, 36)
        .join(''),
    },
  };
}
