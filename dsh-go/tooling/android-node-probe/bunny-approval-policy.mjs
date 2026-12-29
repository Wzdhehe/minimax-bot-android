// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';

const modes = ['default','auto','bypassPermissions'];
// Only the host supplies the lineage. A delegation may narrow, never amplify,
// the parent's live mode. An empty chain is not a known owner.
export function effectiveMode(global, lineage) {
  if (!modes.includes(global) || !Array.isArray(lineage) || !lineage.length) return 'default';
  let index = modes.indexOf(global);
  for (const mode of lineage) {
    if (mode === 'follow') continue;
    if (!modes.includes(mode)) return 'default';
    index = Math.min(index, modes.indexOf(mode));
  }
  return modes[index];
}

export function accountScope(binding) {
  const {owner,generation} = binding();
  if (![owner,generation].every(s => typeof s==='string' && s.trim())) throw Error('ACCOUNT_CHANGED');
  return createHash('sha256').update(JSON.stringify([owner,generation])).digest('hex');
}

// No content, title, project label or model-supplied ownership claims.
export function assignmentPolicy(name, {owned, resolved, denied, sensitive, initial, live}) {
  if (denied || !owned || !resolved) return 'deny';
  if (sensitive || !modes.includes(live) || !modes.includes(initial)) return 'ask';
  if (name==='assignment_create' || name==='assignment_send') return 'allow';
  if ((name==='assignment_cancel' || name==='assignment_stop') &&
      effectiveMode(live,[initial])==='bypassPermissions') return 'allow';
  return 'ask';
}

// Native grants remain mandatory. automaticMode can only narrow a host
// request. Model prose and localized question strings are never parsed.
export function automaticAllowed(card, mode, ubuntu) {
  if (!modes.includes(mode) || card.risk!=='high') return false;
  if (card.action==='browser') return true; // including the native publicAuto preference
  if (mode==='default') return false;
  if (card.source.kind==='task' && ubuntu(card.action)) return true;
  return card.action==='mmx' && (['image generate','speech synthesize'].includes(card.params.command) ||
    (mode==='bypassPermissions' && card.params.command==='video generate'));
}
