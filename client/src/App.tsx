import './App.css';
import { HealthBadge } from './components/HealthBadge';
import { FileUpload } from './components/FileUpload';
import { ChatInterface } from './components/ChatInterface';

function App() {
  return (
    <div className="app">
      <header className="app-header">
        <div>
          <h1 className="app-title">WhatsApp Chat RAG</h1>
          <p className="app-subtitle">KCPL BOP Tender Intelligence</p>
        </div>
        <HealthBadge />
      </header>

      <section className="section">
        <p className="section-title">Upload Chat Export</p>
        <FileUpload />
      </section>

      <hr className="divider" />

      <section className="section">
        <p className="section-title">Ask a Question</p>
        <ChatInterface />
      </section>
    </div>
  );
}

export default App;
