import { CodeDBuggyApp } from './components/CodeDBuggyApp';

const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

export default function App() {
  return <CodeDBuggyApp apiBaseUrl={API_BASE} backendLabel="Spring Boot" />;
}
