import { createApp } from '../ui/app';

const root = document.getElementById('app');
if (!root) throw new Error('Popup root element is missing.');
createApp(root, 'popup');
