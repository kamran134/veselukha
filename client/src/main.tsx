import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AdminApp } from './admin/AdminApp';
import { HostApp } from './host/HostApp';
import { initLang } from './i18n';
import { PlayerApp } from './player/PlayerApp';
import './styles.css';

const path = location.pathname.replace(/\/+$/, '');
const page = path === '/host' ? <HostApp /> : path === '/admin' ? <AdminApp /> : <PlayerApp />;

// The admin page stays in Russian.
if (path !== '/admin') initLang();

createRoot(document.getElementById('root')!).render(<StrictMode>{page}</StrictMode>);
