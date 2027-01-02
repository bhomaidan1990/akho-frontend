import { createContext, useContext, useEffect, useState } from "react";

// Akho syntax colours from the Penpot Design Fixed primary #128663 family.
// Keyword and type use the approved primary and accent tokens.
export const lightSyntaxTheme: Record<string, string> = {
  ".hljs-comment": "#5f7161",
  ".hljs-doctag": "#128663",
  ".hljs-keyword": "#128663",
  ".hljs-meta .hljs-keyword": "#128663",
  ".hljs-template-tag": "#128663",
  ".hljs-template-variable": "#128663",
  ".hljs-type": "#128663",
  ".hljs-variable.language_": "#128663",
  ".hljs-title": "#7a4a12",
  ".hljs-title.class_": "#14532d",
  ".hljs-title.class_.inherited__": "#14532d",
  ".hljs-title.function_": "#7a4a12",
  ".hljs-built_in": "#7a4a12",
  ".hljs-name": "#128663",
  ".hljs-tag": "#128663",
  ".hljs-attr": "#14532d",
  ".hljs-attribute": "#14532d",
  ".hljs-literal": "#14532d",
  ".hljs-meta": "#14532d",
  ".hljs-number": "#0e7490",
  ".hljs-operator": "#14532d",
  ".hljs-variable": "#14532d",
  ".hljs-selector-attr": "#14532d",
  ".hljs-selector-class": "#14532d",
  ".hljs-selector-id": "#14532d",
  ".hljs-regexp": "#9a3412",
  ".hljs-string": "#9a3412",
  ".hljs-meta .hljs-string": "#9a3412",
  ".hljs-params": "#14532d",
};

export const darkSyntaxTheme: Record<string, string> = {
  ".hljs-comment": "#8fae94",
  ".hljs-doctag": "#2fbf8f",
  ".hljs-keyword": "#2fbf8f",
  ".hljs-meta .hljs-keyword": "#2fbf8f",
  ".hljs-template-tag": "#2fbf8f",
  ".hljs-template-variable": "#2fbf8f",
  ".hljs-type": "#2fbf8f",
  ".hljs-variable.language_": "#2fbf8f",
  ".hljs-title": "#e3c07f",
  ".hljs-title.class_": "#a7e8c5",
  ".hljs-title.class_.inherited__": "#a7e8c5",
  ".hljs-title.function_": "#e3c07f",
  ".hljs-built_in": "#e3c07f",
  ".hljs-name": "#2fbf8f",
  ".hljs-tag": "#2fbf8f",
  ".hljs-attr": "#a7e8c5",
  ".hljs-attribute": "#a7e8c5",
  ".hljs-literal": "#a7e8c5",
  ".hljs-meta": "#a7e8c5",
  ".hljs-number": "#7dd3e8",
  ".hljs-operator": "#a7e8c5",
  ".hljs-variable": "#a7e8c5",
  ".hljs-selector-attr": "#a7e8c5",
  ".hljs-selector-class": "#a7e8c5",
  ".hljs-selector-id": "#a7e8c5",
  ".hljs-regexp": "#f0a868",
  ".hljs-string": "#f0a868",
  ".hljs-meta .hljs-string": "#f0a868",
  ".hljs-params": "#a7e8c5",
};

function currentTheme(): Record<string, string> {
  // The app background is dark by default and a host may override it through
  // the editor background variable, so palette follows the actual surface,
  // not the system scheme. Light palette on the dark app fails contrast.
  const background = getComputedStyle(document.body)
    .getPropertyValue("--vscode-editor-background")
    .trim();
  const match = background.match(/^#([0-9a-f]{6})$/i);
  if (!match) {
    return darkSyntaxTheme;
  }
  const value = parseInt(match[1], 16);
  const luminance =
    ((value >> 16) & 0xff) + ((value >> 8) & 0xff) + (value & 0xff);
  return luminance / 3 >= 128 ? lightSyntaxTheme : darkSyntaxTheme;
}

interface SyntaxThemeContextType {
  theme: Record<string, string>;
}

export const SyntaxThemeContext = createContext<SyntaxThemeContextType>({
  theme: currentTheme(),
});

export const SyntaxThemeProvider = ({
  children,
}: {
  children: React.ReactNode;
}) => {
  const [theme, setTheme] = useState<Record<string, string>>(currentTheme);

  useEffect(() => {
    const scheme = window.matchMedia("(prefers-color-scheme: light)");
    const update = () => setTheme(currentTheme());
    scheme.addEventListener("change", update);
    return () => scheme.removeEventListener("change", update);
  }, []);

  return (
    <SyntaxThemeContext.Provider value={{ theme }}>
      {children}
    </SyntaxThemeContext.Provider>
  );
};

export const useSyntaxTheme = () => useContext(SyntaxThemeContext);
