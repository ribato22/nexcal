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
          where: { email },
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

// A login may outlive a role change or a transfer to another clinic.
export const auth = cache(async () => {
  const session = await readLogin();
  if (!session?.user?.id) return null;
  const member = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { role: true, organizationId: true, clinicName: true },
  });
  if (!member) return null;
  return { ...session, user: { ...session.user, ...member, clinicName: member.clinicName ?? "" } };
});
