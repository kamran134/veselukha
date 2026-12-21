import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AdminApp } from './admin/AdminApp';
import { HostApp } from './host/HostApp';
import { PlayerApp } from './player/PlayerApp';
import './styles.css';

const path = location.pathname.replace(/\/+$/, '');
const page = path === '/host' ? <HostApp /> : path === '/admin' ? <AdminApp /> : <PlayerApp />;

createRoot(document.getElementById('root')!).render(<StrictMode>{page}</StrictMode>);
