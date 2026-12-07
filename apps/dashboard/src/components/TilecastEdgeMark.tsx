/** The decorative Tilecast Edge mark. It inherits the surrounding text color;
 * callers provide the product name as text. */
export function TilecastEdgeMark({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 240 240"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M20,85.6C20,73.45 29.85,60.87 42,57.5L154,26.44C159.52,24.91 164,28.14 164,33.67L164,125.67C164,131.19 159.52,136.91 154,138.44L30,172.83C24.48,174.36 20,171.12 20,165.6Z" />
      <path d="M180,27.23C180,22.81 183.58,18.23 188,17.01L208,11.46C214.63,9.62 220,13.51 220,20.14L220,156.14C220,167.18 211.05,178.62 200,181.68L32,228.27C25.37,230.11 20,226.23 20,219.6L20,199.6C20,195.18 23.58,190.61 28,189.38L170,150C175.52,148.47 180,142.75 180,137.23Z" />
    </svg>
  );
}
