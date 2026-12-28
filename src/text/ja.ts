import type { SlotProp } from "../camera/properties.ts";
import type { CameraProblem } from "../camera/usb.ts";
import type { PhotoProblem } from "../photo/load.ts";
import type { DynamicRange, Filter, Grain, Level, Priority, Settings, Sim, WhiteBalance } from "../recipe/settings.ts";

// X-T5 の途中で行が変わらないように、ハイフンのあとに改行しない印（U+2060）を入れている
const sims: Record<Sim, string> = {
  provia: "PROVIA/スタンダード",
  velvia: "Velvia/ビビッド",
  astia: "ASTIA/ソフト",
  "classic-chrome": "クラシッククローム",
  "reala-ace": "REALA ACE",
  "pro-neg-hi": "PRO Neg. Hi",
  "pro-neg-std": "PRO Neg. Std",
  "classic-neg": "クラシックネガ",
  "nostalgic-neg": "ノスタルジックネガ",
  eterna: "ETERNA/シネマ",
  "eterna-bleach-bypass": "ETERNA ブリーチバイパス",
  acros: "ACROS",
  "acros-ye": "ACROS+Yeフィルター",
  "acros-r": "ACROS+Rフィルター",
  "acros-g": "ACROS+Gフィルター",
  monochrome: "モノクロ",
  "monochrome-ye": "モノクロ+Yeフィルター",
  "monochrome-r": "モノクロ+Rフィルター",
  "monochrome-g": "モノクロ+Gフィルター",
  sepia: "セピア",
};

const filters: Record<Filter, string> = { none: "なし", ye: "Ye", r: "R", g: "G" };

const wbs: Record<WhiteBalance, string> = {
  "auto-white": "ホワイト優先",
  auto: "AUTO",
  "auto-ambience": "雰囲気優先",
  daylight: "晴れ",
  shade: "日陰",
  "fluorescent-1": "蛍光灯1",
  "fluorescent-2": "蛍光灯2",
  "fluorescent-3": "蛍光灯3",
  incandescent: "電球",
  underwater: "水中",
  kelvin: "色温度設定",
  "custom-1": "カスタム1",
  "custom-2": "カスタム2",
  "custom-3": "カスタム3",
};
const levels: Record<Level, string> = { off: "OFF", weak: "弱", strong: "強" };
const grains: Record<Grain, string> = {
  off: "OFF",
  "weak-small": "弱・小",
  "strong-small": "強・小",
  "weak-large": "弱・大",
  "strong-large": "強・大",
};
const ranges: Record<DynamicRange, string> = { auto: "AUTO", "100": "100%", "200": "200%", "400": "400%" };
const priorities: Record<Priority, string> = { off: "OFF", weak: "弱", strong: "強", auto: "AUTO" };

const settings: Record<keyof Settings | "filter" | "shift" | "tint", string> = {
  sim: "フィルムシミュレーション",
  filter: "フィルター",
  wb: "ホワイトバランス",
  kelvin: "色温度",
  shift: "WBシフト",
  shiftR: "WBシフト R",
  shiftB: "WBシフト B",
  dr: "ダイナミックレンジ",
  priority: "Dレンジ優先",
  highlight: "ハイライト",
  shadow: "シャドウ",
  color: "カラー",
  tint: "モノクロームカラー",
  monoWarm: "モノクロームカラー WC",
  monoMagenta: "モノクロームカラー MG",
  chrome: "カラークローム・エフェクト",
  chromeBlue: "カラークローム ブルー",
  clarity: "明瞭度",
  sharpness: "シャープネス",
  noise: "高感度ノイズ低減",
  grain: "グレイン・エフェクト",
  skin: "スムーススキン・エフェクト",
};

/** カメラとの通信の失敗。カメラの設定がどうなっているかは、書き込んだかどうかで変わるので、出す側で足す */
const problems: Record<CameraProblem, { title: string; next: string }> = {
  "no-webusb": {
    title: "このブラウザではカメラに接続できません",
    next: "パソコン版のChromeかEdgeで開いてください。レシピの編集とプレビューは、このブラウザでも使えます。",
  },
  cancelled: {
    title: "カメラが選択されていません",
    next: "一覧にX-\u2060T5が表示されないときは、カメラの電源とUSBケーブルを確認し、カメラの接続モードを「USB RAW現像/設定保存読込」にしてください。",
  },
  "in-use": {
    title: "カメラに接続できません",
    next: "macOSの「写真」やFUJIFILM X RAW STUDIOなど、カメラを使用しているアプリと、このアプリを開いているほかのタブを閉じてから、接続し直してください。Windowsでは、カメラのドライバーが原因で接続できないことがあります。",
  },
  "wrong-mode": {
    title: "カメラの接続モードが違います",
    next: "カメラの「ネットワーク/USB設定」→「接続モード」で「USB RAW現像/設定保存読込」を選び、接続し直してください。",
  },
  "not-fujifilm": {
    title: "FUJIFILMのカメラではありません",
    next: "X-\u2060T5を接続して、もう一度選択してください。",
  },
  timeout: {
    title: "カメラから応答がありません",
    next: "カメラの電源を入れ直してから、接続し直してください。",
  },
  disconnected: {
    title: "カメラとの接続が切れました",
    next: "USBケーブルとカメラの電源を確認して、接続し直してください。",
  },
  refused: {
    title: "カメラが操作を受け付けません",
    next: "カメラのドライブモードを1コマ撮影にしてから、もう一度試してください。",
  },
  protocol: {
    title: "カメラからの応答を読み取れませんでした",
    next: "カメラの電源を入れ直してから、接続し直してください。",
  },
  forbidden: {
    title: "カメラに登録できません",
    next: "レシピに、X-\u2060T5での動作が未確認の設定が含まれています。別のレシピを登録してください。",
  },
};

/** 失敗の知らせ。何が起きたか、今どうなっているか、次に何をすればよいか */
export interface Failure {
  title: string;
  state: string;
  next: string;
}

const photoProblems: Record<PhotoProblem, (file: string) => Failure> = {
  "not-supported": (file) => ({
    title: `「${file}」を読み込めません`,
    state: "対応していない形式のため、写真の一覧に追加されていません。",
    next: "RAF、JPEG、PNG、WebP、AVIFのどれかを選択してください。",
  }),
  broken: (file) => ({
    title: `「${file}」を読み込めません`,
    state: "ファイルが壊れているか、対応していない圧縮形式のため、写真の一覧に追加されていません。",
    next: "カメラかメモリーカードから、もう一度コピーしたファイルを試してください。",
  }),
  "too-large": (file) => ({
    title: `「${file}」を読み込めません`,
    state: "200MBを超えているため、写真の一覧に追加されていません。",
    next: "200MB以下のファイルを選択してください。",
  }),
};

const SPACE = "パソコンの空き容量を確認して、もう一度試してください。";
const REOPEN = "ページを開き直して、もう一度試してください。";
const NOT_ADDED = "レシピは追加されていません。";
const BACKUP_NOT_ADDED = "バックアップは追加されていません。";

const failures = {
  recipeNotSaved: {
    title: "レシピをブラウザに保存できませんでした",
    state: "変更した内容は、編集の画面に残っています。",
    next: SPACE,
  },
  recipeNotAdded: { title: "レシピをブラウザに保存できませんでした", state: NOT_ADDED, next: SPACE },
  recipeNotPutBack: (name: string): Failure => ({
    title: `「${name}」の削除を取り消せませんでした`,
    state: "レシピをブラウザに保存できないため、一覧に戻っていません。",
    next: "パソコンの空き容量を確認してください。レシピは、下のボタンでファイルに書き出せます。",
  }),
  recipeNotDeleted: { title: "レシピを削除できませんでした", state: "レシピは一覧に残っています。", next: REOPEN },
  recipeGone: {
    title: "このレシピは、別のタブで削除されています",
    state: "一覧からも削除されました。編集中の内容は残っています。",
    next: "残したい場合は、もう一度保存してください。",
  },
  favoriteNotSaved: {
    title: "お気に入りをブラウザに保存できませんでした",
    state: "お気に入りは、変更前に戻っています。",
    next: SPACE,
  },
  tagsNotSaved: {
    title: "タグをブラウザに保存できませんでした",
    state: "タグは、変更前に戻っています。",
    next: SPACE,
  },
  marksNotImported: {
    title: "お気に入りとタグの一部を読み込めませんでした",
    state: "すでに一覧にあったレシピのお気に入りとタグは、変わっていないものがあります。",
    next: SPACE,
  },
  editsNotKept: {
    title: "保存していない変更を、ブラウザに残せません",
    state: "今の変更は、このページを閉じると失われます。",
    next: "残したいレシピは「保存」を押すか、ファイルに書き出してください。",
  },
  editsUnreadable: {
    title: "保存していない変更の一部を読み込めませんでした",
    state: "保存したレシピは変わっていません。",
    next: "一覧で、変更の途中だったレシピを確認してください。",
  },
  linkNotCopied: {
    title: "リンクをコピーできませんでした",
    state: "クリップボードの内容は変わっていません。",
    next: "もう一度試すか、レシピをファイルに書き出してください。",
  },
  badLink: {
    title: "リンクのレシピを読み込めませんでした",
    state: NOT_ADDED,
    next: "リンクが途中で切れていないか確認してください。",
  },
  photoNotRemoved: {
    title: "写真を一覧から外せませんでした",
    state: "写真は一覧に残っています。",
    next: REOPEN,
  },
  photoNotPutBack: {
    title: "写真をブラウザに保存できませんでした",
    state: "写真は一覧に戻りましたが、このページを閉じると消えます。",
    next: "パソコンの空き容量を確認して、写真を読み込み直してください。",
  },
  photoDamaged: (name: string): Failure => ({
    title: `「${name}」は壊れている可能性があります`,
    state: "写真は一覧に追加されましたが、一部がRAFに含まれるJPEGと大きく違って見えます。",
    next: "カメラかメモリーカードから、もう一度コピーしたファイルを試してください。",
  }),
  photoNotStored: (name: string): Failure => ({
    title: `「${name}」をブラウザに保存できませんでした`,
    state: "写真は一覧に追加されましたが、このページを閉じると消えます。",
    next: "続けて使うには、パソコンの空き容量を確認して、もう一度読み込んでください。",
  }),
  photoMissing: {
    title: "この写真を表示できません",
    state: "ブラウザに保存した写真のファイルが見つかりません。レシピは変わっていません。",
    next: "一覧から外して、もう一度読み込んでください。",
  },
  sampleFailed: {
    title: "サンプル写真を表示できません",
    state: "写真のファイルを読み込めませんでした。レシピは変わっていません。",
    next: "ネットワークの接続を確認して、もう一度読み込んでください。",
  },
  fileUnreadable: (file: string): Failure => ({
    title: `「${file}」を開けません`,
    state: "ファイルが移動されたか、開く許可がありません。何も追加されていません。",
    next: "ファイルの場所を確認して、もう一度選択してください。",
  }),
  notJson: (file: string): Failure => ({
    title: `「${file}」を読み込めません`,
    state: `レシピのファイルではありません。${NOT_ADDED}`,
    next: "このアプリで書き出したレシピのファイル（.json）を選択してください。",
  }),
  newerFile: (file: string): Failure => ({
    title: `「${file}」を読み込めません`,
    state: `X-\u2060T5 Recipe Studioの新しいバージョンで書き出されたファイルです。${NOT_ADDED}`,
    next: "このページを開き直してから、もう一度読み込んでください。",
  }),
  emptyFile: (file: string): Failure => ({
    title: `「${file}」を読み込めません`,
    state: "ファイルに、レシピが1件も入っていません。",
    next: "別のファイルを選択してください。",
  }),
  noSettings: (file: string, recipe: string): Failure => ({
    title: `「${file}」を読み込めません`,
    state: `「${recipe}」に、レシピの設定が入っていません。${NOT_ADDED}`,
    next: "このアプリでもう一度書き出したファイルを選択してください。",
  }),
  badValue: (file: string, recipe: string, key: string): Failure => ({
    title: `「${file}」を読み込めません`,
    state: `「${recipe}」の${key}が、X-\u2060T5で設定できない値です。${NOT_ADDED}`,
    next: "このアプリでもう一度書き出したファイルを選択してください。",
  }),
  badBackup: (file: string): Failure => ({
    title: `「${file}」を読み込めません`,
    state: `バックアップのファイルではないか、壊れています。${BACKUP_NOT_ADDED}`,
    next: "X-\u2060T5 Recipe Studioで書き出したバックアップを選択してください。",
  }),
  otherModel: (file: string, model: string): Failure => ({
    title: `「${file}」を読み込めません`,
    state: `${model}のバックアップです。${BACKUP_NOT_ADDED}`,
    next: "X-\u2060T5のバックアップを選択してください。",
  }),
  simulatedBackup: (file: string): Failure => ({
    title: `「${file}」を読み込めません`,
    state: `練習用カメラのバックアップです。${BACKUP_NOT_ADDED}`,
    next: "読み込むには、先に練習用カメラに接続してください。",
  }),
  backupNotAdded: { title: "バックアップをブラウザに保存できませんでした", state: BACKUP_NOT_ADDED, next: SPACE },
  backupNotDeleted: {
    title: "バックアップを削除できませんでした",
    state: "バックアップは一覧に残っています。",
    next: REOPEN,
  },
  backupInUse: {
    title: "このバックアップは削除できません",
    state: "カメラの設定を元に戻すために必要なバックアップです。一覧に残っています。",
    next: "元に戻す操作が終わってから、もう一度削除してください。",
  },
  recordNotSaved: {
    title: "カメラに書き込んだ記録を、ブラウザに保存できませんでした",
    state: "この画面の表示は、カメラの設定と合っています。ページを開き直すと、古い案内が表示されることがあります。",
    next: "設定を元に戻す場合は、このページを閉じる前に操作してください。",
  },
  recordsUnreadable: {
    title: "バックアップの一覧を読み込めませんでした",
    state: "バックアップがあっても、一覧に表示されません。カメラの設定は変わっていません。",
    next: "ページを開き直してください。",
  },
  photosUnreadable: {
    title: "読み込んだ写真の一覧を開けませんでした",
    state: "前に読み込んだ写真は、一覧に表示されません。サンプル写真は使えます。",
    next: "ページを開き直してください。",
  },
  developUnreadable: {
    title: "カメラで現像した画像を表示できません",
    state: "カメラの設定とレシピは変わっていません。",
    next: "もう一度「カメラで現像」を押してください。",
  },
  developForbidden: {
    title: "カメラで現像できません",
    state:
      "X-\u2060T5での動作が未確認の設定がRAFに含まれているため、現像は中止されました。カメラの設定は変わっていません。",
    next: "X-\u2060T5で撮影した別のRAFを試してください。",
  },
} satisfies Record<string, Failure | ((...names: Array<string>) => Failure)>;

export const ja = {
  lang: "ja",
  app: {
    help: "ヘルプ",
    about: "このアプリについて",
    language: "言語",
    name: "X-T5 Recipe Studio",
    title: "X-T5 Recipe Studio — フィルムシミュレーションレシピの作成と管理",
  },
  hint: "同じ写真に、それぞれのレシピを適用した結果です。レシピをクリックすると、設定を編集してX-\u2060T5に登録できます。",
  views: { label: "表示", recipes: "レシピ", edit: "編集", photos: "写真" },
  sims,
  filters,
  wbs,
  levels,
  grains,
  ranges,
  priorities,
  settings,
  photo: {
    list: "写真の一覧",
    choose: (name: string) => `${name}（写真を変更）`,
    add: "写真を読み込む",
    local: "写真は外部のサーバーに送信されません。",
    types: "RAF、JPEG、PNG、WebP、AVIF",
    applied: (recipe: string) => `すべての写真に「${recipe}」が適用されています`,
    drop: "ここにドロップして読み込む",
    remove: "この写真を一覧から外す",
    removed: (name: string) => `「${name}」を一覧から外しました`,
    loading: "写真を読み込み中",
    loadingRaf: "写真を読み込み中（RAFは数秒かかります）",
    retry: "もう一度読み込む",
    fit: "全体を表示",
    actual: "100%で表示",
    reduced: "長辺4096pxの縮小版のため、細部は元の写真と異なります",
    zoomIn: "拡大",
    zoomOut: "縮小",
    compare: "元の写真と比較",
    divider: "境界線の位置",
    originalRaf: (sim: string | null) => (sim ? `カメラのJPEG（${sim}）` : "カメラのJPEG"),
    originalFile: (sim: string | null) => (sim ? `読み込んだ画像（${sim}）` : "読み込んだ画像"),
    originalSample: "元の写真（PROVIA）",
    approximate: "近似プレビュー",
    fromJpeg: "画像ファイルからの近似プレビュー",
    fromMono: "モノクロの画像のため、色は付きません",
    byCamera: (recipe: string) => `カメラで現像（${recipe}）`,
    about: "プレビューについて",
    onlyPhoto: "写真だけを表示",
    leaveOnlyPhoto: "元の表示に戻る",
    histogram: "RGBヒストグラム",
    alt: (photo: string, recipe: string) => `「${photo}」にレシピ「${recipe}」を適用したプレビュー`,
  },
  photoProblems,
  failures,
  values: {
    compare: (name: string) => `${name}の値を並べて比較`,
    close: "比較を閉じる",
    notPreviewed: "プレビューに反映されない設定",
    notes: {
      shift: "右へ行くほどRが、上へ行くほどBが大きくなります。今の値に近い25通りが並んでいます。",
      tint: "右へ行くほどWCが、上へ行くほどMGが大きくなります。今の値に近い25通りが並んでいます。",
      wb: "カスタム1〜3は、プレビューではAUTOと同じ色になるため、省略されています。",
      kelvin: "2500 K〜10000 Kの代表的な10通りが並んでいます。",
    },
    sameAs: (value: string, other: string) => `「${value}」は、プレビューでは「${other}」と同じ色で表示されます。`,
    drAuto: "カメラに登録するには、100%、200%、400%のどれかに変更してください。",
    closeUp: "写真の一部を拡大した表示です",
  },
  recipe: {
    list: "レシピの一覧",
    create: "新規作成",
    name: "レシピ名",
    unnamed: "名称未設定",
    edited: "（変更あり）",
    unsaved: "（未保存）",
    save: "保存",
    saved: (name: string) => `「${name}」を保存しました`,
    savedFrom: (source: string, name: string) => `「${source}」をもとに、新しいレシピ「${name}」を保存しました`,
    savedApart: (name: string) => `元のレシピが別のタブで変更されていたため、「${name}」として別に保存しました`,
    savedAgain: (name: string) => `元のレシピは別のタブで削除されていたため、「${name}」として新しく保存しました`,
    revert: "変更を破棄",
    reverted: "変更を破棄しました",
    duplicate: "複製",
    duplicated: (name: string) => `「${name}」として複製しました`,
    delete: "削除",
    builtInStays: "付属のレシピは削除できません",
    deleted: (name: string) => `「${name}」を削除しました`,
    export: "ファイルに書き出す",
    notStored: (name: string) =>
      `「${name}」は、このページを閉じると失われます。残したい場合は、ファイルに書き出してください。`,
    share: "リンクをコピー",
    shared: "レシピのリンクをコピーしました",
    received: (name: string) => `リンクのレシピ「${name}」を開きました`,
    favorite: "お気に入り",
    tags: "タグ",
    addTag: "タグを追加",
    tagName: "タグ名",
    removeTag: (tag: string) => `タグ「${tag}」を削除`,
    tagsFull: (max: number) => `タグは${max}個まで付けられます`,
    favoriteLater: "保存すると、お気に入りに追加できます",
    tagRemoved: (tag: string) => `タグ「${tag}」を削除しました`,
    menu: "レシピの操作",
    undo: "取り消す",
    redo: "やり直す",
    undone: "取り消す",
    builtIn: "付属",
    values: "レシピの設定",
    locked: "Dレンジ優先がOFFのときに設定できます",
    colorOnly: "モノクロ、ACROS、セピア以外のフィルムシミュレーションで設定できます",
  },
  library: {
    search: "レシピを検索",
    all: "すべて",
    favorites: "お気に入り",
    mine: "自分のレシピ",
    builtIn: "付属のレシピ",
    filter: "絞り込み",
    allTags: "すべてのタグ",
    files: "レシピの読み込みと書き出し",
    import: "ファイルからレシピを読み込む",
    exportShown: (count: number) => `表示中の${count}件をファイルに書き出す`,
    imported: (count: number) => `${count}件のレシピを読み込みました`,
    importedSame: (count: number, same: number) =>
      `${count}件のレシピを読み込みました。すでに一覧にある${same}件は、追加されていません。`,
    importedNothing: (same: number) => `ファイルのレシピ${same}件は、すでに一覧にあります。`,
    emptySearch: "条件に合うレシピがありません",
    emptySearchHint: "別の言葉で検索するか、絞り込みを解除してください。",
    clearSearch: "条件をすべて解除",
    showAll: "すべてのレシピを表示",
    emptyFavorites: "お気に入りはまだありません",
    emptyFavoritesHint: "レシピの右下にある☆をクリックすると、ここに表示されます。",
    emptyMine: "自分のレシピはまだありません",
    emptyMineHint: "付属のレシピを変更して保存するか、「新規作成」で作ると、ここに表示されます。",
    count: (count: number) => `${count}件`,
    storageBlocked:
      "ブラウザの保存領域を使用できないため、このページを閉じると変更が失われます。残したいレシピはファイルに書き出してください。",
  },
  camera: {
    title: "カメラ",
    open: "カメラに接続",
    register: "カメラに登録",
    recipe: "登録するレシピ",
    opened: (model: string) => `${model} 接続済み`,
    openedShort: "接続済み",
    close: "閉じる",
    steps: [
      "X-\u2060T5の電源を入れ、「ネットワーク/USB設定」→「接続モード」で「USB RAW現像/設定保存読込」を選びます。",
      "X-\u2060T5をUSBケーブルでパソコンに接続します。",
    ],
    chooseStep: (button: string) => `「${button}」を押し、表示された一覧からX-\u2060T5を選びます。`,
    connect: "X-\u2060T5を選択",
    simulate: "練習用カメラで試す",
    simulated: "練習用カメラ",
    simulatedNote: "練習用カメラです。登録しても、実際のカメラの設定は変わりません。",
    waiting: "ブラウザの一覧でカメラを選択してください",
    connecting: "カメラに接続中",
    reading: (done: number, total: number) => `C1〜C7を読み込み中　${done}/${total}`,
    unverified:
      "このアプリが実際のX-\u2060T5で正しく動くかどうかは、まだ確認されていません。大切な設定は、先にFUJIFILM X\u00A0Acquireなどで保存してください。",
    disconnect: "接続を解除",
    firmware: (version: string) => `ファームウェア ${version}`,
    unsupported: (model: string) => `${model}には対応していません`,
    unsupportedBody: "レシピを登録できるのはX-\u2060T5だけです。このカメラの設定は変わっていません。",
    unsupportedNext: "接続を解除して、X-\u2060T5を選択してください。",
    slots: "カスタム登録 C1〜C7",
    noName: "名前なし",
    now: (slot: string) => `今の${slot}`,
    saved: (slot: string) => `バックアップの${slot}`,
    nameLabel: "カメラでの登録名",
    nameHint: "半角の英数字と記号で25文字まで",
    nameBad: (characters: string) => `使えない文字が含まれています: ${characters}`,
    nameEmpty: "登録名を入力してください",
    put: (slot: string) => `${slot}に登録`,
    rename: (slot: string) => `${slot}の登録名だけを変更`,
    newName: (slot: string) => `${slot}の新しい登録名`,
    renameCancel: "キャンセル",
    renameDo: "登録名を変更",
    take: (slot: string) => `${slot}の設定を新しいレシピとして保存`,
    taken: (name: string) => `「${name}」を新しいレシピとして保存しました`,
    unknownValues: (names: string) =>
      `カメラの${names}に、このアプリが対応していない値が設定されています。プレビューとレシピでは、標準の値に置き換えられます。`,
    drAuto:
      "ダイナミックレンジがAUTOのレシピは、カメラに登録できません。レシピのダイナミックレンジを、次のどれかに変更してください。",
    drChanged: (value: string) => `レシピのダイナミックレンジを${value}に変更しました`,
    drTo: (value: string) => `ダイナミックレンジを${value}に変更`,
    tooOld: (sim: string) =>
      `${sim}の登録には、カメラのファームウェア4.00以降が必要です。ファームウェアを更新するか、別のフィルムシミュレーションを選択してください。`,
    drLocked: (slot: string) =>
      `カメラの${slot}はダイナミックレンジがAUTOのため、登録すると元の設定に戻せなくなります。カメラで100%、200%、400%のどれかに変更して${slot}に保存し、接続し直してください。`,
    locked: (slot: string, names: string) =>
      `カメラの${slot}には、登録すると元に戻せなくなる設定があります（${names}）。カメラでこの設定を別の値に変更して${slot}に保存し、接続し直してください。`,
    cannotPut: (slot: string) => `${slot}に登録できません`,
    /** 書きかけの登録を戻すと、今の値が失われるとき */
    losesNow: (slot: string, names: string) =>
      `変更前の設定に戻すと、${slot}の今の設定のうち、次のものはこのアプリでは元に戻せなくなります: ${names}`,
    /** バックアップに戻せないわけ */
    unwritableDr: (slot: string) =>
      `${slot}のダイナミックレンジはAUTOです。このアプリではAUTOを登録できないため、${slot}をこの設定に戻せません。`,
    unwritableValues: (slot: string, names: string) =>
      `${slot}の${names}には、このアプリで登録できない値が入っています。そのため、${slot}をこの設定に戻せません。`,
    drWasAuto:
      "変更前のダイナミックレンジはAUTOです。このアプリではAUTOを登録できないため、カメラでAUTOに設定してください。",
    notRestored: (slot: string) => `${slot}をバックアップの設定に戻せません`,
    unwritableName: (name: string) =>
      `バックアップの登録名「${name}」に、カメラに送信できない文字が含まれています。使える文字は、半角の英数字と記号です。カメラの設定は変わっていません。`,
    unwritableNext: "この設定をレシピとして保存し、使える文字だけの登録名で登録してください。",
    hiddenDr: (slot: string) =>
      `${slot}はDレンジ優先が有効なため、ダイナミックレンジの設定を読み取れません。登録後に${slot}を元に戻しても、ダイナミックレンジだけは、登録したレシピの値のままになります。`,
    losesDr: (slot: string) =>
      `今の${slot}はDレンジ優先が有効なため、ダイナミックレンジの設定を読み取れません。この設定に戻すと、今のダイナミックレンジには戻せなくなります。`,
    tintNotSent: (value: string) =>
      `モノクロームカラーはX-\u2060T5での動作が未確認のため、カメラに登録されません。登録後に、カメラで${value}に設定してください。`,
    tintLeft: (slot: string, value: string) =>
      `モノクロームカラーは登録されていません。カメラで${slot}のモノクロームカラーを${value}に設定してください。`,
    customWb: "カスタムホワイトバランスには、X-\u2060T5に登録されている値が使われます。",
    firstTitle: "初回は登録テストが必要です",
    firstBody: (slot: string) =>
      `テストを実行すると、${slot}の今の設定が、そのまま${slot}に書き込まれます。書き込みの前後で設定が変わらなければ成功です。`,
    firstElsewhere: (slot: string, names: string) =>
      `${slot}には、このアプリでは登録できない値があります（${names}）。別の登録先でテストしてください。`,
    firstDo: "登録テストを実行",
    firstDone: "登録テストに成功しました",
    firstDoneBody: (slot: string) => `${slot}の設定は変わっていません。レシピを登録できます。`,
    writing: {
      written: (slot: string, recipe: string) => `${slot}に「${recipe}」を登録中です。`,
      checked: (slot: string) => `${slot}で登録テストを実行中です。`,
      renamed: (slot: string) => `${slot}の登録名を変更中です。`,
      restored: (slot: string) => `${slot}の設定を復元中です。`,
    },
    keepCable: "USBケーブルを抜かないでください。",
    backingUp: "C1〜C7をバックアップ中",
    sending: "設定を書き込み中",
    verifying: "書き込んだ設定を確認中",
    written: (slot: string, recipe: string) => `${slot}に「${recipe}」を登録しました`,
    writtenBody:
      "カメラから読み取った設定は、登録した内容と一致しています。ほかの6つのカスタム登録は変更されていません。",
    restoredBody: "カメラから読み取った設定は、バックアップの内容と一致しています。",
    restoredExceptDr:
      "カメラから読み取った設定は、バックアップの内容と一致しています。ダイナミックレンジは、Dレンジ優先が有効な間は読み取れません。元の値と違う可能性があるので、カメラで確認してください。",
    renamedBody: "登録名のほかに、変更された設定はありません。",
    renamed: (slot: string) => `${slot}の登録名を変更しました`,
    undone: {
      all: (slot: string) => `${slot}を変更前の設定に戻しました`,
      name: (slot: string) => `${slot}の登録名を元に戻しました`,
      restore: (slot: string) => `${slot}の復元を取り消しました`,
    },
    restored: (slot: string) => `${slot}をバックアップの設定に戻しました`,
    restoreName: (slot: string) => `${slot}の登録名を元に戻す`,
    undoRestore: (slot: string) => `${slot}の復元を取り消す`,
    decideFirst: (slot: string) =>
      `${slot}の前回の変更が、正しく終わっていません。先に「${slot}を変更前の設定に戻す」か「${slot}を今の設定のままにする」を選択してください。`,
    decideFirstOther: (slot: string) =>
      `ほかの登録先への書き込みで、${slot}の設定が変わったままです。先に「${slot}を変更前の設定に戻す」か「${slot}を今の設定のままにする」を選択してください。`,
    /** ほかの登録先の設定。後ろに「も変わりました」が続く */
    settingsOf: (slot: string, names: string) => `${slot}の${names}`,
    strayed:
      "書き込んでいない登録先の設定が変わったため、今は登録できません。変わった設定を元に戻してから接続し直し、もう一度登録テストを実行してください。",
    testFailed: (slot: string) =>
      `登録テストに失敗したため、${slot}には登録できません。${slot}を変更前の設定に戻してからテストし直すか、別の登録先でテストしてください。`,
    unchanged: "カメラの設定は変わっていません。",
    untouched: (slot: string) => `${slot}への書き込みは始まっていません。カメラの設定は変わっていません。`,
    restore: (slot: string) => `${slot}を変更前の設定に戻す`,
    mismatch: (slot: string) => `${slot}に正しく登録されなかった設定があります`,
    mismatchRestored: (slot: string) => `${slot}の一部の設定が、変更前の値に戻っていません`,
    mismatchOthers: (slot: string, others: string) => `${slot}への書き込みで、${others}も変わりました`,
    mismatchOnlyOthers: (slot: string, others: string) => `${slot}への書き込みで、${others}が変わりました。`,
    matched: (slot: string) => `${slot}の設定は、書き込んだ内容と一致しています。`,
    checkFailed: (slot: string) => `${slot}の登録テストに失敗しました`,
    mismatchBody: {
      written: (names: string) => `書き込んだ内容と一致しない設定: ${names}`,
      checked: (names: string) => `テストの前後で変わった設定: ${names}`,
      restored: (names: string) => `戻らなかった設定: ${names}`,
    },
    mismatchOnCamera: (slot: string, names: string) => `${slot}の${names}は、このアプリでは元に戻せません。`,
    originalValues: (values: string) => `カメラで、変更前の値（${values}）に設定してください。`,
    originalUnknown: "変更前の値を表示できないため、カメラで設定を確認してください。",
    changedOnCamera: (slot: string, names: string) => `${slot}の${names}が変わりました`,
    othersMatched: (slot: string) => `${slot}のほかの設定は、書き込んだ内容と一致しています。`,
    mismatchElsewhere: (slots: string) => `この書き込みで、${slots}も変わりました。`,
    interrupted: {
      written: (slot: string) => `${slot}への登録が中断されました`,
      checked: (slot: string) => `${slot}の登録テストが中断されました`,
      renamed: (slot: string) => `${slot}の登録名の変更が中断されました`,
      restored: (slot: string) => `${slot}の設定を戻す操作が中断されました`,
    },
    notBackedUp: (slot: string) => `${slot}への書き込みは中止されました`,
    notBackedUpState: "書き込む前のバックアップを、ブラウザに保存できませんでした。カメラの設定は変わっていません。",
    notBackedUpNext: "パソコンの空き容量を確認して、もう一度試してください。",
    interruptedBody: (slot: string) =>
      `${slot}の設定は、一部だけが変わっている可能性があります。変更前の設定はバックアップにあります。`,
    refusedSetting: (name: string) => `カメラが「${name}」の設定を受け付けませんでした。`,
    refusedAdvice:
      "カメラのドライブモードが1コマ撮影ではない場合は、先に1コマ撮影に変更してください。元に戻したあと、もう一度試してください。",
    refusedSim: "もう一度試しても受け付けられない場合は、別のフィルムシミュレーションを選択してください。",
    refusedTest: "もう一度試しても受け付けられない場合は、別の登録先でテストしてください。",
    refusedAgain: (slot: string) =>
      `カメラのドライブモードが1コマ撮影ではない場合は、1コマ撮影に変更してから、もう一度「${slot}を変更前の設定に戻す」を押してください。それでも戻せない場合は、変更前の設定をレシピとして保存し、同じ値をカメラで設定してください。`,
    unknownReplaced: (names: string) =>
      `${names}は、このアプリが対応していない値のため、標準の値に置き換えられました。`,
    takePrevious: "変更前の設定をレシピとして保存",
    restoreNow: "下のボタンを押すと、変更前の設定に戻せます。",
    restoreLater: "X-\u2060T5を接続すると元に戻せます。",
    pendingLater: (when: string, _slot: string) => `X-\u2060T5を接続すると、${when}のバックアップの設定に戻せます。`,
    pendingLost: (slot: string) =>
      `${slot}の設定は、一部だけが変わっている可能性があります。変更前のバックアップが見つからないため、このアプリでは元に戻せません。カメラで${slot}の設定を確認してください。`,
    pendingTitles: {
      mismatch: (slot: string) => `${slot}に正しく登録されなかった設定があります`,
      other: (slot: string, target: string | null) =>
        target
          ? `${target}への書き込みで変わった${slot}の設定が、まだ元に戻っていません`
          : `${slot}の設定が変わったまま、まだ元に戻っていません`,
    },
    pendingBody: (when: string, _slot: string) => `${when}のバックアップの設定に戻せます。`,
    pendingEarlier: (when: string, slot: string) =>
      `今接続しているX-\u2060T5が、${when}に接続していたものと同じなら、そのときのバックアップの設定に戻せます。別のX-\u2060T5の場合は、「${slot}を今の設定のままにする」を選択してください。`,
    otherCamera:
      "接続しているカメラの設定は、バックアップと大きく違います。登録したときとは別のカメラの可能性があります。",
    ignore: (slot: string) => `${slot}を今の設定のままにする`,
    ignored: (slot: string) => `${slot}は今の設定のままです`,
    reconnect: "接続し直す",
    chooseAgain: "もう一度選択",
    look: "詳細を表示",
    pick: "登録先を選択してください",
    pickHint: "カメラで設定を保存したことのある登録先を選んでください。",
    sameName: "今の登録名と同じです",
    backups: "バックアップ",
    backupsHint: "カメラの設定を変更する前の、C1〜C7の設定です。このブラウザに保存されています。",
    backupsHintSimulated: "練習用カメラのバックアップです。このページを閉じると消えます。",
    backupReasons: {
      written: (slot: string, name: string) => `${slot}に「${name}」を登録する前`,
      restored: (slot: string) => `${slot}の設定を戻す前`,
      checked: (slot: string) => `${slot}の登録テストの前`,
      renamed: (slot: string, name: string) => `${slot}の登録名を「${name}」に変更する前`,
    },
    half: (slot: string) => `${slot}の変更に失敗した直後の設定です`,
    fromFile: "ファイルから読み込み",
    noBackups: "カメラに書き込む前に、C1〜C7の設定が自動でバックアップされます。",
    downloadBackup: "ファイルに書き出す",
    removeBackup: "削除",
    backupRemoved: "バックアップを1つ削除しました",
    loadBackup: "ファイルから読み込む",
    backupLoaded: "バックアップを読み込みました",
    backupKnown: "このバックアップは、すでに一覧にあります",
    backupInUse: "このバックアップは、カメラの設定を元に戻すために必要なため、削除できません。",
    restoreSlot: "設定を戻す登録先",
    restoreNeedsCamera: "カメラの設定を戻すには、X-\u2060T5を接続してください。",
    restoreNeedsPractice: (button: string) =>
      `このバックアップの設定に戻すには、「${button}」を押して、練習用カメラに接続してください。`,
    restoreNeedsTest:
      "カメラの設定を戻すには、登録テストが必要です。上の一覧でC1〜C7のどれかを選んで、テストを実行してください。",
    restoreFrom: (slot: string) => `${slot}をこの設定に戻す`,
    develop: "カメラで現像",
    developHint:
      "表示中のRAFをX-\u2060T5で現像し、近似プレビューと並べて比較できます。RAFはUSBでX-\u2060T5に送信されます。",
    developNeedsRaf: "X-\u2060T5で撮影したRAFを読み込むと使えます。",
    developNeedsCamera: "練習用カメラでは使えません。X-\u2060T5を接続すると使えます。",
    developStages: {
      sending: "RAFをカメラに送信中",
      developing: "カメラで現像中",
      receiving: "現像した画像を受信中",
    },
    developDone: "カメラで現像しました",
    developSkipped: (names: string) => `次の設定は、撮影時の値で現像されました: ${names}`,
    props: {
      name: "登録名",
      sim: settings.sim,
      wb: settings.wb,
      kelvin: settings.kelvin,
      shiftR: settings.shiftR,
      shiftB: settings.shiftB,
      dr: settings.dr,
      priority: settings.priority,
      highlight: settings.highlight,
      shadow: settings.shadow,
      color: settings.color,
      monoWarm: settings.monoWarm,
      monoMagenta: settings.monoMagenta,
      chrome: settings.chrome,
      chromeBlue: settings.chromeBlue,
      clarity: settings.clarity,
      sharpness: settings.sharpness,
      noise: settings.noise,
      grain: settings.grain,
      skin: settings.skin,
      imageSize: "画像サイズ",
      imageQuality: "画質モード",
      lensModulation: "点像復元処理",
      colorSpace: "色空間",
    } satisfies Record<SlotProp, string>,
    problems,
  },
  about: {
    title: "プレビューについて",
    items: [
      {
        name: "フィルムシミュレーション",
        body: "X100VI（ファームウェア1.32、ISO125、DR100%）の実測値に基づく色です。X100VIのセンサーと画像処理エンジンはX-\u2060T5と同じ世代ですが、X-\u2060T5の実測値ではありません。",
      },
      {
        name: "そのほかの設定",
        body: "公開された実測値が見つからなかったため、効果は推定です。変化の方向と強さは、カメラでの仕上がりと違うことがあります。",
      },
      {
        name: "プレビューに反映されない設定",
        body: "高感度ノイズ低減とスムーススキン・エフェクトです。また、次の値は、別の値と同じ色で表示されます。ホワイトバランスの「カスタム1〜3」は「AUTO」と、ダイナミックレンジの「AUTO」は「100%」と、Dレンジ優先の「AUTO」は「弱」と同じです。カメラには、プレビューの色ではなく、レシピの設定が登録されます。ただし、ダイナミックレンジがAUTOのレシピは登録できず、モノクロームカラーは登録されません。",
      },
      {
        name: "RAF",
        body: "ブラウザで現像した画像です。中間の明るさが、RAFに含まれるカメラのJPEGとそろうように調整されています。明るい部分と暗い部分は、JPEGと違うことがあります。ホワイトバランスがAUTOのときは、カメラがRAFに記録したAUTOの値で表示されます。その値が記録されていないRAFは、撮影時のホワイトバランスで表示されます。",
      },
      {
        name: "JPEGなどの画像ファイル",
        body: "FUJIFILMのカメラで撮影したJPEGは、記録されているフィルムシミュレーションの色を取り除いてから、レシピが適用されます。フィルムシミュレーションの記録がない画像は、PROVIA/スタンダードで撮影した写真として扱われます。色は推定で、ハイライトやカラーなど、撮影時のほかの設定は取り除かれません。モノクロの画像に、色は付きません。どの画像も、昼の光（5300 K）の下で撮影した写真として扱われます。電球などの下で撮影した写真では、ホワイトバランスの効果がカメラと違います。",
      },
      {
        name: "大きな写真",
        body: "長辺が4096pxを超える写真は、4096pxに縮小して表示されます。ピントやシャープネスを、元の写真の画素単位で確認することはできません。",
      },
      {
        name: "カメラでの仕上がりの確認",
        body: "X-\u2060T5を接続し、X-\u2060T5で撮影したRAFを読み込んで「カメラで現像」を押してください。カメラで現像した画像と、近似プレビューを並べて比較できます。",
      },
    ],
    privacy: "写真とレシピは、このブラウザの中に保存されます。外部のサーバーには送信されません。",
    credit: "サンプル写真: Google「HDR+ dataset」（CC BY-SA 4.0）のRAWを加工したものです。",
    licenses: "使用しているソフトウェアと素材のライセンス",
    trademark:
      "FUJIFILMとは関係のない個人制作のアプリです。フィルムシミュレーション名は富士フイルム株式会社の商標です。",
  },
  keys: {
    title: "キーボード操作",
    items: {
      views: "レシピ / 編集 / 写真",
      photo: "編集の画面で、前の写真 / 次の写真",
      recipe: "前のレシピ / 次のレシピ",
      sims: "フィルムシミュレーションを並べて比較",
      compare: "元の写真と比較",
      hold: "押している間、元の写真を表示",
      zoom: "拡大 / 縮小 / 全体 / 100%",
      only: "写真だけを表示",
      save: "保存",
      undo: "取り消す / やり直す",
      search: "レシピを検索",
      help: "ヘルプ",
    },
  },
  common: { close: "閉じる", dismiss: "メッセージを閉じる", starting: "準備中" },
  fatal: {
    webgl: "写真を表示できません",
    kept: "保存したレシピと写真は、ブラウザに残っています。",
    webglBody:
      "Chromeの設定の「システム」で「グラフィック アクセラレーションが使用可能な場合は使用する」をオンにして、このページを開き直してください。",
    film: "色のデータを読み込めませんでした",
    filmBody: "ネットワークの接続を確認して、もう一度読み込んでください。",
    reload: "もう一度読み込む",
  },
  tags: {
    color: "カラー",
    mono: "モノクロ",
    street: "街",
    nature: "自然",
    people: "人物",
    food: "食べ物",
    night: "夜",
    warm: "暖色",
    cool: "寒色",
  },
  presets: {
    standard: "標準",
    westSun: "夕方の暖かい光",
    dryTown: "くすんだ色",
    beech: "深い緑",
    ridge: "鮮やかな色",
    album: "色あせたプリント",
    skin: "やわらかい肌色",
    matinee: "映画のような色",
    firstSnow: "青白い色",
    lastTrain: "夜の深い青",
    counter: "料理向けの暖かい色",
    harbor: "曇りの日の渋い色",
    blackForest: "コントラストの強いモノクロ",
    softMono: "やわらかいモノクロ",
    newsprint: "粒子の粗いモノクロ",
  },
  samples: {
    coneflower: "エキナセアと蜂",
    houses: "カラフルな家並み",
    oak: "苔のついたオーク",
    peak: "森の上の岩山",
    face: "岩壁の前の人物",
    blossom: "八重桜",
    goose: "池のカナダガン",
    backlit: "逆光の人物",
    snow: "晴れた雪原",
    neon: "夜のネオン",
    square: "曇り空の旧市街",
    forest: "森の中の山道",
    pizza: "焼きたてのピザ",
    dog: "白い犬",
    shore: "波の荒い海岸",
    dusk: "草の穂と夕日",
    bluehour: "夕暮れの街と橋",
    snowfall: "雪の降る斜面",
    study: "ピアノのある書斎",
    gallery: "窓の大きな展示室",
  },
};

export type Text = typeof ja;
