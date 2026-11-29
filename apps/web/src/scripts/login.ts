// Formulario de ingreso. En local la API corre en :8787; si no, en el mismo dominio.
const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
const API = (import.meta.env.PUBLIC_API_BASE_URL || (LOCAL ? "http://localhost:8787" : location.origin)).replace(/\/$/, "");
const form = document.getElementById("login-form") as HTMLFormElement;
const error = document.getElementById("login-error") as HTMLParagraphElement;
const button = document.getElementById("login-button") as HTMLButtonElement;
const userInput = document.getElementById("username") as HTMLInputElement;
const passInput = document.getElementById("password") as HTMLInputElement;

function showError(message: string) {
  error.textContent = message;
  error.hidden = false;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const username = userInput.value.trim();
  const password = passInput.value;
  error.hidden = true;
  if (!username || !password) return showError("Escribe usuario y contraseña.");
  if (username.length > userInput.maxLength || password.length > passInput.maxLength) {
    return showError("Usuario o contraseña demasiado largos.");
  }
  button.disabled = true;
  button.textContent = "Ingresando…";
  try {
    const res = await fetch(`${API}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ username, password }),
    });
    if (res.ok) {
      location.replace("/");
      return;
    }
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    showError(body.message ?? "No se pudo ingresar.");
  } catch {
    showError("No hay conexión con el servidor.");
  } finally {
    passInput.value = "";
    button.disabled = false;
    button.textContent = "Ingresar";
  }
});
