/**
 * Compact structured message catalog mapped by API error code so the browser avoids
 * eagerly loading the full 175 KB legacy string table during default English sessions.
 */
export const messageCodes = {
  LOCAL_ONLY: {
    en: 'Only local addresses are allowed.',
    'zh-CN': '只允许从本机地址访问。'
  },
  NOT_FOUND: {
    en: 'Page not found.',
    'zh-CN': '页面不存在。'
  },
  INVALID_ORIGIN: {
    en: 'Invalid request origin. Refresh the local page and retry.',
    'zh-CN': '请求来源无效，请刷新本机页面后重试。'
  },
  PAYLOAD_TOO_LARGE: {
    en: 'The request body is too large.',
    'zh-CN': '请求内容过大。'
  },
  SHUTTING_DOWN: {
    en: 'StackForge is shutting down.',
    'zh-CN': 'StackForge 正在关闭。'
  },
  INVALID_JSON: {
    en: 'Invalid JSON request.',
    'zh-CN': 'JSON 请求格式无效。'
  },
  INTERNAL_ERROR: {
    en: 'StackForge could not complete this request. Try again.',
    'zh-CN': 'StackForge 无法完成这个请求，请重试。'
  },
  UPLOAD_TIMEOUT: {
    en: 'The request upload timed out. Try again.',
    'zh-CN': '接收请求超时，请重试。'
  },
  TASK_RUNNING: {
    en: 'A task is running. Wait or cancel it.',
    'zh-CN': '已有任务正在执行，请等待或取消。'
  },
  CLONE_RUNNING: {
    en: 'Wait for the GitHub clone to finish.',
    'zh-CN': '请等待 GitHub 克隆完成。'
  },
  REMOVAL_RUNNING: {
    en: 'Wait for the project to finish moving to the trash.',
    'zh-CN': '请等待项目移到回收站。'
  },
  WORKSPACE_BUSY: {
    en: 'Wait for StackForge to finish its current task.',
    'zh-CN': '请等待 StackForge 完成当前任务。'
  },
  PROJECT_NOT_FOUND: {
    en: 'This project was not found in StackForge.',
    'zh-CN': 'StackForge 的记录中找不到这个项目。'
  },
  PROJECT_REGISTRATION_CHANGED: {
    en: 'The project registration has changed. Refresh Projects and try again.',
    'zh-CN': '项目登记已更改。请刷新「项目」页后重试。'
  },
  DIAGNOSTIC_SOURCE_REQUIRED: {
    en: 'Choose an operation for the diagnostic report.',
    'zh-CN': '请选择要生成诊断报告的操作。'
  },
  JOB_NOT_FOUND: {
    en: 'Cannot find this creation task.',
    'zh-CN': '找不到这个创建任务。'
  },
  TASK_CANCEL_REQUIRED: {
    en: 'Choose a task to cancel.',
    'zh-CN': '请选择要取消的任务。'
  },
  TASK_CANCEL_UNCONFIRMED: {
    en: 'Could not confirm cancellation. Refresh Tasks to check its status.',
    'zh-CN': '无法确认取消结果，请刷新任务中心查看。'
  },
  TASK_NOT_CANCELLABLE: {
    en: 'This task is no longer cancellable. Refresh Tasks to check its status.',
    'zh-CN': '这项任务已无法取消，请刷新任务中心查看。'
  },
  LOCATION_SAVE_FAILED: {
    en: 'Unable to save this location: {error}',
    'zh-CN': '无法保存此位置：{error}'
  }
};
