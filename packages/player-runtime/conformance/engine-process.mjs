export function engineFailure(child, result) {
  if (child.error) {
    return `process startup failed (${child.error.code ?? "unknown"}): ${child.error.message}`;
  }
  if (child.signal) return `process terminated by ${child.signal}`;
  if (result?.failure) return result.failure;
  if (child.status !== 0) return `process exited with code ${child.status}`;
  return result ? null : "no result";
}
