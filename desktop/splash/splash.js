// The shell fills the line in its own language by setting the hash: #starting, or #failed.
const words = {
  en: ['Starting Shoutfetti…', 'Shoutfetti could not start. Quit and open it again; the log is in the app data folder.'],
  de: ['Shoutfetti startet …', 'Shoutfetti konnte nicht starten. Beenden Sie die App und öffnen Sie sie erneut; das Protokoll liegt im Datenordner der App.'],
  es: ['Iniciando Shoutfetti…', 'Shoutfetti no pudo iniciarse. Ciérralo y ábrelo de nuevo; el registro está en la carpeta de datos de la app.'],
  fr: ['Démarrage de Shoutfetti…', 'Shoutfetti n’a pas pu démarrer. Quittez puis rouvrez l’app ; le journal se trouve dans le dossier de données de l’app.'],
  it: ['Avvio di Shoutfetti…', 'Shoutfetti non si è avviato. Chiudilo e riaprilo; il registro è nella cartella dati dell’app.'],
  ja: ['Shoutfetti を起動しています…', 'Shoutfetti を起動できませんでした。いったん終了してもう一度開いてください。ログはアプリのデータフォルダにあります。'],
  ko: ['Shoutfetti를 시작하는 중…', 'Shoutfetti를 시작할 수 없습니다. 종료한 뒤 다시 여세요. 로그는 앱 데이터 폴더에 있습니다.'],
  'pt-BR': ['Iniciando o Shoutfetti…', 'Não foi possível iniciar o Shoutfetti. Feche e abra de novo; o registro está na pasta de dados do app.'],
  'zh-Hans': ['正在启动 Shoutfetti…', '无法启动 Shoutfetti。请退出后重新打开；日志在应用数据文件夹中。'],
};
const lang = navigator.languages.map((l) => (l.startsWith('zh') ? 'zh-Hans' : l.startsWith('pt') ? 'pt-BR' : l.slice(0, 2))).find((l) => words[l]) ?? 'en';
document.documentElement.lang = lang;
document.getElementById('line').textContent = words[lang][location.hash === '#failed' ? 1 : 0];
window.addEventListener('hashchange', () => location.reload());
