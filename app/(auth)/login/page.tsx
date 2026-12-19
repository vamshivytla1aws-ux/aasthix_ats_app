import LoginForm from "@/components/auth/LoginForm";
import PasswordSetupForm from "@/components/auth/PasswordSetupForm";

export default function LoginPage({ searchParams }: { searchParams?: { setup?: string } }) {
  return searchParams?.setup === "1" ? <PasswordSetupForm /> : <LoginForm />;
}
