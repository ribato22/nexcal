import { cache } from "react";
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { compare } from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { authConfig } from "@/lib/auth.config";

/**
 * Auth.js configuration LENGKAP (Node.js runtime).
 * Menggunakan authConfig sebagai base, ditambah Credentials provider.
 * Digunakan oleh Server Actions dan API routes.
 */
const { handlers, auth: readLogin, signIn, signOut } = NextAuth({
  ...authConfig,
  callbacks: {
    ...authConfig.callbacks,
    async jwt(params) {
      const token = await authConfig.callbacks.jwt(params);
      if (!token.id) return null;
      // Check every session read, including /api/auth/session and existing login cookies.
      const member = await prisma.user.findUnique({
        where: { id: token.id, deactivatedAt: null, sessionVersion: token.sessionVersion },
        select: { role: true, organizationId: true, clinicName: true },
      });
      if (!member) return null;
      return { ...token, ...member, clinicName: member.clinicName ?? "" };
    },
  },
  providers: [
    Credentials({
      name: "credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          return null;
        }

        const email = credentials.email as string;
        const password = credentials.password as string;

        const user = await prisma.user.findUnique({
          where: { email, deactivatedAt: null },
        });

        if (!user) {
          return null;
        }

        const isPasswordValid = await compare(password, user.hashedPassword);

        if (!isPasswordValid) {
          return null;
        }

        return {
          id: user.id,
          sessionVersion: user.sessionVersion,
          email: user.email,
          name: user.name,
          role: user.role,
          clinicName: user.clinicName,
          organizationId: user.organizationId,
        };
      },
    }),
  ],
});

export { handlers, signIn, signOut };

export const auth = cache(async () => readLogin());
