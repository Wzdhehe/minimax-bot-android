// SPDX-License-Identifier: AGPL-3.0-only
// Only structured selections may bind a project. Never parse chat text.
export function dispatchProject(spaces, id, selected) {
  if (!id || (selected && selected !== id)) throw Error('bunny_space_invalid');
  const project = spaces.find(s => s.id === id && s.name !== '内部空间');
  if (!project) throw Error('bunny_space_invalid');
  return project;
}
