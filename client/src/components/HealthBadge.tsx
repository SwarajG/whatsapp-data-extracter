import { useEffect, useState } from 'react';
import { fetchHealth } from '../api';
import { HealthStatus } from '../types';
import './HealthBadge.css';

export function HealthBadge() {
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [checking, setChecking] = useState(true);

  async function check() {
    setChecking(true);
    try {
      const h = await fetchHealth();
      setHealth(h);
    } catch {
      setHealth(null);
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    check();
    const interval = setInterval(check, 30000);
    return () => clearInterval(interval);
  }, []);

  const dotClass = checking ? 'checking' : health?.qdrant === 'connected' ? 'connected' : 'disconnected';
  const label = checking
    ? 'Checking…'
    : health?.qdrant === 'connected'
    ? `Connected · ${health.chunksIndexed} chunks`
    : 'Disconnected';

  return (
    <div className="health-badge">
      <div className={`health-dot ${dotClass}`} />
      <span>{label}</span>
    </div>
  );
}
