// Only loaded by the Vite test page. This component is never routed by the app.
import { createRoot } from 'react-dom/client';
import { PacketRelease } from '../../../src/components/ReviewedPacket';
import '../../../src/styles/brandTokens.css';
export function mountPacket(workspaceId, packetId) {
  createRoot(document.getElementById('root')).render(
    <PacketRelease packetId={packetId} auth={{ workspaceId, accessToken: 'seller' }} buyerEmail="" />,
  );
}
