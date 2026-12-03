import { DefaultSession, DefaultUser } from "next-auth";
import { DefaultJWT } from "next-auth/jwt";

declare module "next-auth" {
  interface Session {
    loginId?: string;
    user: {
      id: string;
      role: string;
      clinicName: string;
      organizationId: string | null;
    } & DefaultSession["user"];
  }

  interface User extends DefaultUser {
    sessionVersion: number;
    role: string;
    clinicName: string | null;
    organizationId: string | null;
  }
}

declare module "next-auth/jwt" {
  interface JWT extends DefaultJWT {
    sessionVersion?: number;
    loginId?: string;
    id: string;
    role: string;
    clinicName: string;
    organizationId: string | null;
  }
}
