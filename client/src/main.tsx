import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HostApp } from './host/HostApp';
import { PlayerApp } from './player/PlayerApp';
import './styles.css';

const isHost = location.pathname.replace(/\/+$/, '') === '/host';

createRoot(document.getElementById('root')!).render(<StrictMode>{isHost ? <HostApp /> : <PlayerApp />}</StrictMode>);
