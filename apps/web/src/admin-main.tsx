import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/app.css';
import { AdminApp } from './admin-app';

const root = document.getElementById('root');
if (root === null) throw new Error('Missing application root');
createRoot(root).render(<AdminApp />);
