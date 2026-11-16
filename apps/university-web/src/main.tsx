import { createRoot } from 'react-dom/client';
import './styles.css';
import { UniversityAdminApp } from './university-admin-app';

const root = document.getElementById('root');
if (root === null) throw new Error('Missing application root');
createRoot(root).render(<UniversityAdminApp />);
