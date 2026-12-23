# 저울 → 키보드 입력 (Sartorius Cubis, USB 포트 Printer output 모드)
# 저울의 PRINT 키를 누르면 무게 숫자(예: 9.070)를 현재 커서 위치에 입력하고 Enter 를 누릅니다.
# 창을 닫으면 멈춥니다.

$PortName  = 'COM3'     # 장치 관리자에 나온 포트 번호
$SendEnter = $true      # 값 뒤에 Enter 를 누를지 ($false 로 바꾸면 숫자만 입력)

Add-Type -AssemblyName System.Windows.Forms
$Host.UI.RawUI.WindowTitle = "저울 입력기 ($PortName)"

function Open-Scale {
  while ($true) {
    try {
      $p = New-Object System.IO.Ports.SerialPort $PortName, 9600, ([System.IO.Ports.Parity]::Odd), 8, ([System.IO.Ports.StopBits]::One)
      $p.Handshake = [System.IO.Ports.Handshake]::None
      $p.DtrEnable = $true
      $p.RtsEnable = $true
      $p.NewLine = "`n"
      $p.ReadTimeout = 1000
      $p.Open()
      Write-Host "[$(Get-Date -Format HH:mm:ss)] 저울 연결됨 ($PortName). 무게칸을 클릭하고 저울의 PRINT 키를 누르세요." -ForegroundColor Green
      return $p
    } catch {
      Write-Host "[$(Get-Date -Format HH:mm:ss)] $PortName 을(를) 열 수 없습니다. 3초 뒤 다시 시도합니다. (저울 USB 연결, 다른 프로그램/테스트 페이지가 포트를 쓰는지 확인)" -ForegroundColor Yellow
      Start-Sleep -Seconds 3
    }
  }
}

$port = Open-Scale
while ($true) {
  try {
    $line = $port.ReadLine().Trim()
  } catch [System.TimeoutException] {
    continue
  } catch {
    Write-Host "[$(Get-Date -Format HH:mm:ss)] 연결이 끊어졌습니다. 다시 연결합니다." -ForegroundColor Yellow
    try { $port.Close() } catch { }
    $port = Open-Scale
    continue
  }
  if ($line -eq '') { continue }

  # 예: "N     +    9.070 mg"  → 부호와 숫자만 꺼냄. 단위가 붙은 줄(안정된 값)만 받음
  if ($line -match '([+-])?\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s*$') {
    $value = $Matches[2]
    if ($Matches[1] -eq '-') { $value = '-' + $value }
    $keys = $value
    if ($SendEnter) { $keys += '{ENTER}' }
    [System.Windows.Forms.SendKeys]::SendWait($keys)
    Write-Host "[$(Get-Date -Format HH:mm:ss)] 입력: $value $($Matches[3])   (받은 값: $line)"
  } else {
    Write-Host "[$(Get-Date -Format HH:mm:ss)] 건너뜀 (안정되지 않았거나 무게 줄이 아님): $line" -ForegroundColor DarkGray
  }
}
