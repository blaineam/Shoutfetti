import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { loadLanguage } from './i18n.ts';
import '@fontsource/nunito/latin-700.css';
import '@fontsource/nunito/latin-800.css';
import '@fontsource/nunito/latin-ext-700.css';
import '@fontsource/nunito/latin-ext-800.css';
import './styles.css';
import { applyTheme, savedTheme } from './theme.ts';

applyTheme(savedTheme());

// The words are loaded before anything is drawn.
void loadLanguage().finally(() => createRoot(document.getElementById('root')!).render(<App />));
