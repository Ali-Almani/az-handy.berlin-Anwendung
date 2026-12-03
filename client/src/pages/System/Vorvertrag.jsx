import { Navigate } from 'react-router-dom';
import { TICKETING_VORVERTRAG_PATH } from '../../constants/routes';

/** Alte URL – Vorvertrag läuft über Ticketing System · Vorvertrag */
export default function Vorvertrag() {
  return <Navigate to={TICKETING_VORVERTRAG_PATH} replace />;
}
