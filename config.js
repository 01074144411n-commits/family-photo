// =====================================================================
// 솔빛네 사진함 설정
// Supabase 대시보드 → Project Settings → API 에서 두 값을 복사해 넣으세요.
// anon(publishable) 키는 공개돼도 괜찮은 키예요. 실제 보호는 DB의 권한 규칙(RLS)이 해요.
// 절대 service_role 키를 여기에 넣지 마세요.
// =====================================================================
export const CONFIG = {
  SUPABASE_URL: "https://owdodpvnioygbgvlsfkq.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_67Mmo4T-HlPUBxxbqn3aJA_Y_vSt_hN",

  // 저장 공간 표시 기준 (Supabase 무료 요금제는 1GB)
  STORAGE_LIMIT_GB: 1,

  // 사진 저장 방식
  //  false: 긴 쪽 MAX_EDGE 픽셀로 줄인 JPG로 저장 (무료 요금제에서 추천)
  //  true : 원본 파일 그대로 저장 (미니PC로 옮긴 뒤 추천)
  KEEP_ORIGINAL: false,
  MAX_EDGE: 2048,
  JPEG_QUALITY: 0.85,
  THUMB_EDGE: 480,
};
