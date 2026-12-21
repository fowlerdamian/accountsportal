import { Routes, Route, Navigate } from 'react-router-dom';
import ProceduresHome from './pages/ProceduresHome';
import ProcedureView from './pages/ProcedureView';
import ProcedureEdit from './pages/ProcedureEdit';
import QualityLog from './pages/QualityLog';
import RegisterPage from './pages/RegisterPage';

// Procedures library. This app used to be an ISO document generator; it is now
// the place staff look up how a job is done (see lib/procedures.ts).
export default function ComplianceApp() {
  return (
    <Routes>
      <Route index element={<ProceduresHome />} />
      <Route path="new" element={<ProcedureEdit />} />
      <Route path="log" element={<QualityLog />} />
      <Route path="r/:key" element={<RegisterPage />} />
      <Route path="p/:code" element={<ProcedureView />} />
      <Route path="p/:code/edit" element={<ProcedureEdit />} />
      <Route path="*" element={<Navigate to="/compliance" replace />} />
    </Routes>
  );
}
