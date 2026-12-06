import { workspaceLabels } from '../contracts/workspace-labels.mjs';
import { readFile } from 'node:fs/promises';

const pageLinks = {
  '/': 'Create project',
  '/dashboard': 'Dashboard',
  '/environment': 'Environment',
  '/integrations': 'Integrations',
  '/projects': 'Projects',
  '/settings': 'Settings',
  '/tasks': 'Tasks'
};

const mobileLinks = {
  '/': ['/dashboard', '/tasks', '/environment'],
  '/dashboard': ['/projects', '/tasks', '/settings'],
  '/environment': ['/dashboard'],
  '/integrations': ['/dashboard', '/environment'],
  '/projects': ['/dashboard', '/tasks'],
  '/settings': ['/dashboard'],
  '/tasks': ['/dashboard', '/projects']
};

const readFragment = asset => readFile(new URL('../../public/' + asset, import.meta.url), 'utf8');
const options =
  '<option value="en" lang="en">English</option><option value="zh-CN" lang="zh-CN">' +
  workspaceLabels.chinese +
  '</option>';

function renderLanguage(aria = '') {
  return '<select id="language"' + aria + '>' + options + '</select>';
}

export async function renderWorkspace(html, pathname, version) {
  const create = pathname === '/';
  const [sidebar, topbar, extra] = await Promise.all([
    readFragment('shared/sidebar.html'),
    readFragment('shared/topbar.html'),
    create ? readFragment('create/sidebar-requirements.html') : ''
  ]);
  const sidebarHref = create ? '/#project-form' : pathname;
  const activeHref = create ? '#project-form' : pathname;
  const activeClass = pathname === '/projects' ? 'side-active projects-nav' : 'side-active';
  const navigation = sidebar
    .replace(
      'class="side-link" href="' + sidebarHref + '"',
      'class="' + activeClass + '" href="' + activeHref + '" aria-current="page"'
    )
    .replace('{{sidebar-extra}}', () => extra)
    .trim();

  const links = mobileLinks[pathname].map(route => {
    const label = pageLinks[route];
    return '<a class="mobile-task-link" href="' + route + '" data-i18n="' + label + '">' + label + '</a>';
  });
  if (pathname !== '/settings') {
    links.push(
      '<label class="language-control" for="language">' +
        workspaceLabels.language +
        renderLanguage(' aria-label="' + workspaceLabels.language + '"') +
        '</label>'
    );
  }
  if (create)
    links.push('<span class="local-indicator"><span data-i18n="Running locally">Running locally</span></span>');
  const title = create ? 'Project generator' : pageLinks[pathname];
  const header = topbar
    .replace('{{workspace-title}}', '<span data-i18n="' + title + '">' + title + '</span>')
    .replace('{{topbar-tools}}', links.join(''))
    .trim();
  return html
    .replace('<!-- workspace-sidebar -->', () => navigation)
    .replace('<!-- workspace-topbar -->', () => header)
    .replace('<!-- workspace-language -->', () => renderLanguage())
    .replace('{{version}}', version);
}
