// The window's only door into the app: a small, named API (no Node access in the page).
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = (channel) => (fn) => {
  const handler = (_e, data) => fn(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};
const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('notch', {
  state: call('state:get'),
  setSettings: call('settings:set'),
  answer: call('approval'),
  ask: call('ask'),
  askAudio: call('ask:audio'),
  history: call('history'),
  pairCode: call('pair:code'),
  redeem: call('pair:redeem'),
  devices: call('devices'),
  revoke: call('devices:revoke'),
  reconnect: call('reconnect'),
  undo: call('undo'),
  runRoutine: call('routine:run'),
  addFolder: call('folders:add'),
  pickFolder: call('pick:folder'),
  pickFile: call('pick:file'),
  openPermission: call('permissions:open'),
  openLogs: call('open:logs'),
  setVolume: call('volume:set'),
  conversations: call('conversations'),
  conversation: call('conversation'),
  alerts: call('alerts'),
  tracking: call('tracking'),
  files: call('files:list'),
  openFile: call('files:open'),
  revealFile: call('files:reveal'),
  dragFiles: (paths) => ipcRenderer.send('files:drag', paths),
  dropAction: call('drop:action'),
  pathFor: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  server: call('server'),
  whatsapp: call('whatsapp:status'),
  whatsappEnable: call('whatsapp:enable'),
  whatsappLogout: call('whatsapp:logout'),
  whatsappLink: call('whatsapp:link'),
  whatsappImport: call('whatsapp:import'),
  onWhatsapp: on('whatsapp'),                   // the controls: track, alert_action, quiet, automations, robot, pins… (PROTOCOL.md 3)
  snip: call('snip'),
  meetingStart: call('meeting:start'),
  meetingStop: call('meeting:stop'),
  onAlertUpdate: on('alert_update'),
  onAutomationsChanged: on('automations_changed'),
  onPinsChanged: on('pins_changed'),
  onQuiet: on('quiet'),
  onRobot: on('robot'),
  onMeeting: on('meeting'),
  onAlert: on('alert'),
  onConversationsChanged: on('conversations_changed'),
  onTrackingChanged: on('tracking_changed'),
  onFilesChanged: on('files_changed'),
  onNav: on('nav'),
  onVolume: on('volume'),
  onStatus: on('status'),
  onActivity: on('activity'),
  onApprovals: on('approvals'),
  onState: on('state'),
  onTranscript: on('transcript'),
  onTheme: on('theme'),
});
