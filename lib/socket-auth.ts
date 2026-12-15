import { jwtVerify } from 'jose';
import { isPortalAccountActive } from './patient-portal-auth';
import { getDbPool } from './db';

const JWT_SECRET = new TextEncoder().encode(
  process.env.JWT_SECRET || 'change-this-to-a-random-secret-in-production'
);

export interface SocketAuthPayload {
  userId: string;
  email: string;
  role?: 'admin' | 'fogpótlástanász' | 'technikus' | 'beutalo_orvos';
  userType: 'doctor' | 'patient';
  patientId?: string; // Ha beteg, akkor a beteg ID-ja
}

/**
 * Socket.io handshake authentication
 * Verifies JWT token from cookies or handshake auth
 */
export async function verifySocketAuth(
  cookies: Record<string, string>, mode?: string
): Promise<SocketAuthPayload | null> {
  try {
    // Próbáljuk meg az orvos token-t
    const authToken = cookies['auth-token'];
    if (authToken && mode !== 'patient') {
      try {
        const { payload } = await jwtVerify(authToken, JWT_SECRET);
        const userId = payload.userId as string;
        const email = payload.email as string;
        const role = payload.role as 'admin' | 'fogpótlástanász' | 'technikus' | 'beutalo_orvos';

        // Ellenőrizzük, hogy a felhasználó aktív-e
        const pool = getDbPool();
        const userResult = await pool.query(
          'SELECT active, role FROM users WHERE id = $1',
          [userId]
        );

        if (userResult.rows.length === 0 || !userResult.rows[0].active) {
          return null;
        }

        return {
          userId,
          email,
          role: userResult.rows[0].role ?? role,
          userType: 'doctor',
        };
      } catch {
        // Ha az orvos token nem érvényes, próbáljuk a beteg session-t
      }
    }

    // Próbáljuk meg a beteg portal session-t
    const patientSession = cookies['patient_portal_session'];
    if (patientSession && mode !== 'doctor') {
      try {
        const { payload } = await jwtVerify(patientSession, JWT_SECRET);
        
        if (payload.type === 'patient_portal' && typeof payload.patientId === 'string'
            && await isPortalAccountActive(payload.patientId)) {
          return {
            userId: payload.patientId,
            email: '',
            userType: 'patient',
            patientId: payload.patientId,
          };
        }
      } catch {
        return null;
      }
    }

    return null;
  } catch (error) {
    console.error('Socket auth error:', error);
    return null;
  }
}
