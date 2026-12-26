/**
 * Hand-recorded daemon responses for the download-client contract tests.
 *
 * Each payload follows the shape the real service documents (field names, units and value
 * formats as they come off the wire, including fields Questarr ignores), instead of the
 * minimal object a unit test would invent. They are not captured from a live service, so
 * when a real response differs from one of these, fix the fixture first and then the client.
 *
 * Sources: SABnzbd 4.x API wiki (`mode=queue`, `mode=history`, `mode=addfile`), NZBGet 21
 * API docs (`listgroups`, `history`, `status`, `append`), Deluge 2 Web UI JSON-RPC,
 * Synology Download Station Web API guide, TorBox and Real-Debrid public API docs.
 */

// -- SABnzbd ------------------------------------------------------------------------------

export const sabQueueSlot = (overrides: Record<string, unknown> = {}) => ({
  status: "Downloading",
  index: 0,
  password: "",
  avg_age: "2d",
  script: "None",
  direct_unpack: "10/30",
  mb: "4096.00",
  mbleft: "2048.00",
  mbmissing: "0.0",
  size: "4.0 GB",
  sizeleft: "2.0 GB",
  filename: "Some.Game-GRP",
  labels: [],
  priority: "Normal",
  cat: "games",
  timeleft: "0:23:21",
  percentage: "50",
  nzo_id: "SABnzbd_nzo_abc123",
  unpackopts: "3",
  ...overrides,
});

export const sabQueue = (
  slots: Array<Record<string, unknown>> = [sabQueueSlot()],
  overrides: Record<string, unknown> = {}
) => ({
  queue: {
    version: "4.3.2",
    paused: false,
    pause_int: "0",
    paused_all: false,
    diskspace1: "512.31",
    diskspace2: "512.31",
    diskspace1_norm: "512.3 G",
    diskspace2_norm: "512.3 G",
    diskspacetotal1: "931.51",
    diskspacetotal2: "931.51",
    speedlimit: "100",
    speedlimit_abs: "",
    have_warnings: "0",
    finishaction: null,
    quota: "0 ",
    have_quota: false,
    left_quota: "0 ",
    cache_art: "0",
    cache_size: "0 B",
    kbpersec: "1536.00",
    speed: "1.5 M",
    mbleft: "2048.00",
    mb: "4096.00",
    sizeleft: "2.0 GB",
    size: "4.0 GB",
    noofslots_total: slots.length,
    noofslots: slots.length,
    start: 0,
    limit: 10,
    finish: 10,
    status: "Downloading",
    timeleft: "0:23:21",
    eta: "unknown",
    slots,
    ...overrides,
  },
});

export const sabHistorySlot = (overrides: Record<string, unknown> = {}) => ({
  action_line: "",
  duplicate_key: "",
  meta: null,
  fail_message: "",
  loaded: false,
  size: "4.0 GB",
  category: "games",
  pp: "D",
  retry: 0,
  script: "None",
  nzb_name: "Some.Game-GRP.nzb",
  download_time: 612,
  storage: "/downloads/complete/games/Some.Game-GRP",
  has_rating: false,
  status: "Completed",
  script_line: "",
  completed: 1767000000,
  nzo_id: "SABnzbd_nzo_done01",
  downloaded: 4294967296,
  report: "",
  password: "",
  path: "/downloads/incomplete/Some.Game-GRP",
  postproc_time: 41,
  name: "Some.Game-GRP",
  url: "",
  md5sum: "0123456789abcdef0123456789abcdef",
  bytes: 4294967296,
  url_info: "",
  stage_log: [
    {
      name: "Download",
      actions: ["Downloaded in 10 minutes 12 seconds at an average of 6.7 MB/s"],
    },
    { name: "Unpack", actions: ["[Some.Game-GRP.rar] Unpacked 1 files/folders in 41 seconds"] },
  ],
  ...overrides,
});

export const sabHistory = (slots: Array<Record<string, unknown>>) => ({
  history: {
    noofslots: slots.length,
    ppslots: 0,
    day_size: "4.0 GB",
    week_size: "4.0 GB",
    month_size: "4.0 GB",
    total_size: "4.0 GB",
    last_history_update: 1767000100,
    slots,
  },
});

export const sabAddFileOk = { status: true, nzo_ids: ["SABnzbd_nzo_new001"] };
export const sabApiKeyError = { status: false, error: "API Key Incorrect" };
export const sabVersion = { version: "4.3.2" };

// -- NZBGet (XML-RPC) -----------------------------------------------------------------------

/** Encodes a JS value the way NZBGet's XML-RPC server does (`<i4>`, `<boolean>`, plain tags). */
export function xmlRpcValue(value: unknown): string {
  if (typeof value === "boolean") return `<boolean>${value ? 1 : 0}</boolean>`;
  if (typeof value === "number") {
    return Number.isInteger(value) ? `<i4>${value}</i4>` : `<double>${value}</double>`;
  }
  if (typeof value === "string") {
    const escaped = value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return `<string>${escaped}</string>`;
  }
  if (Array.isArray(value)) {
    return `<array><data>${value.map((v) => `<value>${xmlRpcValue(v)}</value>`).join("")}</data></array>`;
  }
  if (value && typeof value === "object") {
    const members = Object.entries(value)
      .map(([k, v]) => `<member><name>${k}</name><value>${xmlRpcValue(v)}</value></member>`)
      .join("");
    return `<struct>${members}</struct>`;
  }
  return "<string></string>";
}

export const xmlRpcResponse = (value: unknown): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<methodResponse><params><param><value>${xmlRpcValue(value)}</value></param></params></methodResponse>`;

export const xmlRpcFault = (code: number, message: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<methodResponse><fault><value><struct><member><name>faultCode</name><value><i4>${code}</i4></value></member><member><name>faultString</name><value><string>${message}</string></value></member></struct></value></fault></methodResponse>`;

/** One `listgroups` entry. NZBGet reports sizes in MB and has no per-group download rate. */
export const nzbgetGroup = (overrides: Record<string, unknown> = {}) => ({
  NZBID: 42,
  NZBName: "Some.Game-GRP",
  NZBNicename: "Some.Game-GRP",
  Kind: "NZB",
  URL: "",
  NZBFilename: "Some.Game-GRP.nzb",
  DestDir: "/downloads/intermediate/Some.Game-GRP.#42",
  FinalDir: "",
  Category: "games",
  FileSizeLo: 0,
  FileSizeHi: 1,
  FileSizeMB: 4096,
  RemainingSizeLo: 2147483648,
  RemainingSizeHi: 0,
  RemainingSizeMB: 2048,
  PausedSizeLo: 0,
  PausedSizeHi: 0,
  PausedSizeMB: 0,
  FileCount: 120,
  RemainingFileCount: 60,
  RemainingParCount: 0,
  MinPostTime: 1766000000,
  MaxPostTime: 1766000100,
  TotalArticles: 6000,
  SuccessArticles: 3000,
  FailedArticles: 0,
  Health: 1000,
  CriticalHealth: 900,
  DupeKey: "",
  DupeScore: 0,
  DupeMode: "SCORE",
  Deleted: false,
  DownloadedSizeLo: 2147483648,
  DownloadedSizeHi: 0,
  DownloadedSizeMB: 2048,
  DownloadTimeSec: 300,
  PostTotalTimeSec: 0,
  ParTimeSec: 0,
  RepairTimeSec: 0,
  UnpackTimeSec: 0,
  MessageCount: 4,
  ExtraParBlocks: 0,
  Parameters: [],
  ScriptStatuses: [],
  ServerStats: [],
  PostInfoText: "NONE",
  PostStageProgress: 0,
  PostStageTimeSec: 0,
  Status: "DOWNLOADING",
  Log: [],
  ...overrides,
});

export const nzbgetHistoryItem = (overrides: Record<string, unknown> = {}) => ({
  NZBID: 41,
  Name: "Other.Game-GRP",
  RemainingFileCount: 0,
  RetryData: false,
  HistoryTime: 1766100000,
  Status: "SUCCESS/ALL",
  Log: [],
  NZBNicename: "Other.Game-GRP",
  NZBFilename: "Other.Game-GRP.nzb",
  Kind: "NZB",
  URL: "",
  DestDir: "/downloads/dst/games/Other.Game-GRP",
  FinalDir: "",
  Category: "games",
  ParStatus: "SUCCESS",
  ExParStatus: "NONE",
  UnpackStatus: "SUCCESS",
  MoveStatus: "SUCCESS",
  ScriptStatus: "NONE",
  DeleteStatus: "NONE",
  MarkStatus: "NONE",
  UrlStatus: "NONE",
  FileSizeLo: 0,
  FileSizeHi: 1,
  FileSizeMB: 4096,
  FileCount: 120,
  MinPostTime: 1766000000,
  MaxPostTime: 1766000100,
  TotalArticles: 6000,
  SuccessArticles: 6000,
  FailedArticles: 0,
  Health: 1000,
  CriticalHealth: 900,
  DownloadedSizeLo: 0,
  DownloadedSizeHi: 1,
  DownloadedSizeMB: 4096,
  DownloadTimeSec: 600,
  PostTotalTimeSec: 60,
  ParTimeSec: 5,
  RepairTimeSec: 0,
  UnpackTimeSec: 50,
  MessageCount: 20,
  DupeKey: "",
  DupeScore: 0,
  DupeMode: "SCORE",
  Parameters: [],
  ScriptStatuses: [],
  ServerStats: [],
  ...overrides,
});

export const nzbgetStatus = {
  RemainingSizeLo: 2147483648,
  RemainingSizeHi: 0,
  RemainingSizeMB: 2048,
  ForcedSizeMB: 0,
  DownloadedSizeMB: 2048,
  MonthSizeMB: 100000,
  DaySizeMB: 4096,
  ArticleCacheMB: 0,
  DownloadRate: 6291456,
  AverageDownloadRate: 5000000,
  DownloadLimit: 0,
  ThreadCount: 12,
  ParJobCount: 0,
  PostJobCount: 0,
  UrlCount: 0,
  UpTimeSec: 86400,
  DownloadTimeSec: 3600,
  ServerPaused: false,
  DownloadPaused: false,
  Download2Paused: false,
  ServerStandBy: false,
  PostPaused: false,
  ScanPaused: false,
  QuotaReached: false,
  FeedActive: false,
  QueueScriptCount: 0,
  NewsServers: [{ ID: 1, Active: true }],
  FreeDiskSpaceLo: 3221225472,
  FreeDiskSpaceHi: 100,
  FreeDiskSpaceMB: 512000,
};

// -- Deluge (Web UI JSON-RPC) ---------------------------------------------------------------

export const delugeOk = (result: unknown, id = 1) => ({ result, error: null, id });
export const delugeError = (message: string, code = 1, id = 1) => ({
  result: null,
  error: { message, code },
  id,
});

export const DELUGE_HASH = "0123456789abcdef0123456789abcdef01234567";

export const delugeTorrentStatus = (overrides: Record<string, unknown> = {}) => ({
  name: "Some.Game-GRP",
  state: "Downloading",
  progress: 42.5,
  download_payload_rate: 2097152,
  upload_payload_rate: 65536,
  eta: 1800,
  total_size: 4294967296,
  all_time_download: 1825361100,
  ratio: 0.03,
  num_peers: 4,
  num_seeds: 12,
  message: "OK",
  label: "games",
  ...overrides,
});

// -- Synology Download Station --------------------------------------------------------------

export const synoOk = (data: unknown) => ({ data, success: true });
export const synoError = (code: number) => ({ error: { code }, success: false });

/** `SYNO.API.Info query` on DSM 6.x, where only the legacy task API exists. */
export const synoApiInfoLegacy = synoOk({
  "SYNO.API.Auth": { maxVersion: 6, minVersion: 1, path: "auth.cgi" },
  "SYNO.DownloadStation.Info": {
    maxVersion: 2,
    minVersion: 1,
    path: "DownloadStation/info.cgi",
  },
  "SYNO.DownloadStation.Task": {
    maxVersion: 3,
    minVersion: 1,
    path: "DownloadStation/task.cgi",
  },
  "SYNO.FileStation.Info": { maxVersion: 2, minVersion: 1, path: "FileStation/info.cgi" },
});

export const synoLoginOk = synoOk({ sid: "xYzSessionId123" });

export const synoLegacyTask = (overrides: Record<string, unknown> = {}) => ({
  additional: {
    detail: {
      completed_time: 0,
      connected_leechers: 0,
      connected_peers: 3,
      connected_seeders: 2,
      create_time: 1766000000,
      destination: "downloads/games",
      seedelapsed: 0,
      started_time: 1766000010,
      total_peers: 0,
      total_pieces: 4096,
      unzip_password: "",
      uri: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Some.Game",
      waiting_seconds: 0,
    },
    transfer: {
      size_downloaded: 524288000,
      size_uploaded: 1048576,
      speed_download: 1048576,
      speed_upload: 0,
    },
  },
  id: "dbid_123",
  size: 1048576000,
  status: "downloading",
  title: "Some.Game-GRP",
  type: "bt",
  username: "admin",
  ...overrides,
});

export const synoTaskList = (tasks: unknown[]) => synoOk({ offset: 0, tasks, total: tasks.length });

// -- TorBox -----------------------------------------------------------------------------------

export const torboxOk = (data: unknown, detail = "Found.") => ({
  success: true,
  error: null,
  detail,
  data,
});

export const torboxUser = {
  id: 1234,
  auth_id: "00000000-0000-0000-0000-000000000000",
  created_at: "2025-01-02T03:04:05Z",
  updated_at: "2026-12-01T10:00:00Z",
  plan: 2,
  total_downloaded: 123456789,
  customer: "cus_xxx",
  is_subscribed: true,
  premium_expires_at: "2027-02-01T00:00:00Z",
  cooldown_until: "2026-01-01T00:00:00Z",
  email: "user@example.com",
  user_referral: "abc",
  base_email: "user@example.com",
  total_bytes_downloaded: 123456789,
  total_bytes_uploaded: 0,
  torrents_downloaded: 10,
  web_downloads_downloaded: 0,
  usenet_downloads_downloaded: 0,
  additional_concurrent_slots: 0,
  long_term_seeding: false,
  long_term_storage: false,
  is_vendor: false,
  vendor_id: null,
  purchases_referred: 0,
};

export const torboxTorrent = (overrides: Record<string, unknown> = {}) => ({
  id: 987,
  auth_id: "00000000-0000-0000-0000-000000000000",
  server: 30,
  hash: "0123456789abcdef0123456789abcdef01234567",
  name: "Some.Game-GRP",
  magnet: null,
  size: 4294967296,
  active: true,
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:05:00Z",
  download_state: "downloading",
  seeds: 14,
  peers: 3,
  ratio: 0,
  progress: 0.4,
  download_speed: 3145728,
  upload_speed: 0,
  eta: 1200,
  torrent_file: true,
  expires_at: null,
  download_present: false,
  download_finished: false,
  cached: false,
  tracker: null,
  availability: 1,
  files: [
    {
      id: 0,
      md5: null,
      hash: "abc",
      name: "Some.Game-GRP/game.iso",
      size: 4294967296,
      zipped: false,
      s3_path: "x/y",
      infected: false,
      mimetype: "application/x-iso9660-image",
      short_name: "game.iso",
      absolute_path: "/torrents/987/game.iso",
    },
  ],
  ...overrides,
});

// -- Real-Debrid ------------------------------------------------------------------------------

export const rdUser = {
  id: 1234567,
  username: "someuser",
  email: "user@example.com",
  points: 1000,
  locale: "en",
  avatar: "https://fcdn.real-debrid.com/0830/images/avatars/1.png",
  type: "premium",
  premium: 15724800,
  expiration: "2027-03-01T10:00:00.000Z",
};

export const rdTorrentListItem = (overrides: Record<string, unknown> = {}) => ({
  id: "ABCD1234EFGH5",
  filename: "Some.Game-GRP",
  hash: "0123456789abcdef0123456789abcdef01234567",
  bytes: 4294967296,
  host: "real-debrid.com",
  split: 2000,
  progress: 40,
  status: "downloading",
  added: "2026-12-20T10:00:00.000Z",
  links: [],
  speed: 3145728,
  seeders: 20,
  ...overrides,
});

export const rdTorrentInfo = (overrides: Record<string, unknown> = {}) => ({
  ...rdTorrentListItem(),
  original_filename: "Some.Game-GRP",
  original_bytes: 4294967296,
  files: [
    { id: 1, path: "/Some.Game-GRP/game.iso", bytes: 4294967290, selected: 1 },
    { id: 2, path: "/Some.Game-GRP/readme.nfo", bytes: 6, selected: 0 },
  ],
  ...overrides,
});

// -- Transmission ---------------------------------------------------------------------------

export const TRANSMISSION_HASH = "0123456789abcdef0123456789abcdef01234567";

/** A full torrent-get row, as Transmission 4 returns it when every field is requested. */
export const transmissionTorrent = (overrides: Record<string, unknown> = {}) => ({
  id: 7,
  hashString: TRANSMISSION_HASH,
  name: "Some.Game-GRP",
  status: 4,
  percentDone: 0.425,
  rateDownload: 2097152,
  rateUpload: 65536,
  eta: 1800,
  totalSize: 4294967296,
  downloadedEver: 1825361100,
  peersSendingToUs: 4,
  peersGettingFromUs: 1,
  uploadRatio: 0.03,
  errorString: "",
  error: 0,
  labels: ["games"],
  trackerStats: [
    {
      announce: "udp://tracker.example:1337/announce",
      tier: 0,
      isBackup: false,
      announceState: 1,
      lastAnnounceSucceeded: true,
      lastAnnounceResult: "Success",
      lastAnnounceTime: 1766000000,
      nextAnnounceTime: 1766001800,
      seederCount: 25,
      leecherCount: 6,
    },
  ],
  ...overrides,
});

export const transmissionOk = (args: Record<string, unknown> = {}) => ({
  arguments: args,
  result: "success",
});

// -- qBittorrent ----------------------------------------------------------------------------

export const QB_HASH = "0123456789abcdef0123456789abcdef01234567";

/** One `torrents/info` entry from qBittorrent 5.x (fields Questarr ignores are kept). */
export const qbTorrent = (overrides: Record<string, unknown> = {}) => ({
  added_on: 1766000000,
  amount_left: 2469606196,
  auto_tmm: false,
  availability: 1.2,
  category: "games",
  comment: "",
  completed: 1825361100,
  completion_on: -1,
  content_path: "/downloads/games/Some.Game-GRP",
  dl_limit: -1,
  dlspeed: 2097152,
  download_path: "",
  downloaded: 1825361100,
  downloaded_session: 1825361100,
  eta: 1800,
  f_l_piece_prio: false,
  force_start: false,
  has_metadata: true,
  inactive_seeding_time_limit: -2,
  infohash_v1: QB_HASH,
  infohash_v2: "",
  last_activity: 1766000900,
  magnet_uri: `magnet:?xt=urn:btih:${QB_HASH}`,
  max_inactive_seeding_time: -1,
  max_ratio: -1,
  max_seeding_time: -1,
  name: "Some.Game-GRP",
  num_complete: 25,
  num_incomplete: 6,
  num_leechs: 1,
  num_seeds: 4,
  priority: 1,
  progress: 0.425,
  ratio: 0.03,
  ratio_limit: -2,
  save_path: "/downloads/games",
  seeding_time: 0,
  seeding_time_limit: -2,
  seen_complete: 0,
  seq_dl: false,
  size: 4294967296,
  state: "downloading",
  super_seeding: false,
  tags: "",
  time_active: 600,
  total_size: 4294967296,
  tracker: "udp://tracker.example:1337/announce",
  trackers_count: 1,
  up_limit: -1,
  uploaded: 54760833,
  uploaded_session: 54760833,
  upspeed: 65536,
  hash: QB_HASH,
  ...overrides,
});

// -- rTorrent (d.multicall2 rows) -----------------------------------------------------------

export const RT_HASH = "0123456789ABCDEF0123456789ABCDEF01234567";

/**
 * One `d.multicall2` row in the order Questarr requests: hash, name, state, complete, size,
 * completed bytes, down rate, up rate, ratio (x1000), peers connected, peers complete,
 * message, custom1. rTorrent reports the info hash in upper case.
 */
export const rtRow = (overrides: Partial<Record<string, unknown>> = {}): unknown[] => {
  const base: Record<string, unknown> = {
    hash: RT_HASH,
    name: "Some.Game-GRP",
    state: 1,
    complete: 0,
    size: 4294967296,
    completed: 1825361100,
    down: 2097152,
    up: 65536,
    ratio: 30,
    connected: 5,
    peersComplete: 4,
    message: "",
    custom1: "games",
    ...overrides,
  };
  return Object.values(base);
};
