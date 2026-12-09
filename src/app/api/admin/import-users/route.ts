import { NextRequest, NextResponse } from "next/server";
import { createCrmImporter, type ImportRequest } from "@/lib/crm-import-engine";

export const runtime = "edge";

export async function POST(request: NextRequest) {
  if (process.env.NEXT_PUBLIC_CRM_BACKGROUND_IMPORT === "1") {
    return NextResponse.json({ message: "Импорт переведён в фоновый режим. Обновите страницу Хаба." }, { status: 409 });
  }
  try {
    const body = (await request.json()) as ImportRequest & { idToken?: string };
    const importer = createCrmImporter({
      adminEmail: process.env.NEXT_PUBLIC_ADMIN_EMAIL ?? "psnkzeducation@gmail.com",
      apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? "AIzaSyBvX9x2IFLzG5nf8akzWmzLuv7r442XiKY",
      projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "travel-edu-app",
      serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON ?? process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON ?? "",
    });
    if (!body?.idToken || !(await importer.verifyAdmin(body.idToken))) {
      return NextResponse.json({ message: "Нет прав администратора." }, { status: 403 });
    }
    const result = await importer.importBatch(body);
    return NextResponse.json(result.data, { status: result.status });
  } catch (error) {
    console.error("CRM import request failed", error);
    return NextResponse.json({ message: "Не удалось выполнить импорт пользователей." }, { status: 500 });
  }
}
