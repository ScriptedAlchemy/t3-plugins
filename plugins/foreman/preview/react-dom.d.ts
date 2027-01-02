declare module "react-dom/client" {
  export const createRoot: (host: Element) => { render: (node: React.ReactNode) => void };
}
