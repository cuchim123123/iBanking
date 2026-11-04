import { createRoot } from 'react-dom/client';

function App() {
  return (
    <main>
      <h1>iBanking Tuition Payment</h1>
      <p>Tuition payment application foundation</p>
    </main>
  );
}

const root = document.getElementById('root');
if (root === null) throw new Error('Missing application root');
createRoot(root).render(<App />);
