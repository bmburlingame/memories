import { Navigate, Route, Routes } from "react-router-dom";
import { isSignedIn } from "./auth";
import { Shell } from "./Shell";
import { SignInPage } from "./pages/SignInPage";
import { ViewerPage } from "./pages/ViewerPage";

function Guard({ children }: { children: React.ReactNode }) {
  if (!isSignedIn()) return <Navigate to="/signin" replace />;
  return children;
}

export function App() {
  return (
    <Routes>
      <Route path="/signin" element={<SignInPage />} />
      <Route
        path="/viewer/:id"
        element={
          <Guard>
            <ViewerPage />
          </Guard>
        }
      />
      <Route
        path="/*"
        element={
          <Guard>
            <Shell />
          </Guard>
        }
      />
    </Routes>
  );
}
