(function (root) {
'use strict';

const KEY = 'pxdh.projects.v1.';
const cleanName = value => String(value || '').trim().slice(0, 80);
const cleanNotes = value => String(value || '').trim().slice(0, 12000);
const projectInstructions = project => project?.notes ? `Project: ${project.name}\nProject notes (apply only to this request):\n${project.notes}` : '';

class ProjectStore {
  constructor(storage, scope) {
    this.storage = storage;
    this.scope = String(scope || '');
    this.key = KEY + encodeURIComponent(this.scope);
    this.data = { projects: [], chats: {} };
    try {
      const parsed = JSON.parse(storage?.getItem(this.key) || 'null');
      if (parsed && Array.isArray(parsed.projects) && parsed.chats && typeof parsed.chats === 'object') this.data = parsed;
    } catch { /* malformed or inaccessible local storage: start empty */ }
  }
  save() { try { this.storage.setItem(this.key, JSON.stringify(this.data)); } catch { /* storage optional */ } }
  list() { return this.data.projects.map(p => ({ ...p })); }
  create(name, notes = '') {
    name = cleanName(name);
    if (!name) throw new Error('Project name is required');
    const project = { id: `project_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`, name, notes: cleanNotes(notes) };
    this.data.projects.push(project); this.save(); return { ...project };
  }
  update(id, patch) {
    const project = this.data.projects.find(p => p.id === id);
    if (!project) throw new Error('Project not found');
    if ('name' in patch) { const name = cleanName(patch.name); if (!name) throw new Error('Project name is required'); project.name = name; }
    if ('notes' in patch) project.notes = cleanNotes(patch.notes);
    this.save(); return { ...project };
  }
  remove(id) {
    this.data.projects = this.data.projects.filter(p => p.id !== id);
    for (const [key, value] of Object.entries(this.data.chats)) if (value === id) delete this.data.chats[key];
    this.save();
  }
  associate(agent, sessionId, projectId) {
    if (!sessionId) return;
    const key = `${agent}:${sessionId}`;
    if (projectId && this.data.projects.some(p => p.id === projectId)) this.data.chats[key] = projectId;
    else delete this.data.chats[key];
    this.save();
  }
  projectFor(agent, sessionId) {
    const id = this.data.chats[`${agent}:${sessionId}`];
    const p = this.data.projects.find(x => x.id === id);
    return p ? { ...p } : null;
  }
}
if (typeof module !== 'undefined' && module.exports) module.exports = { ProjectStore, projectInstructions };
if (root) root.ProjectStoreAPI = { ProjectStore, projectInstructions };
})(typeof window !== 'undefined' ? window : null);
