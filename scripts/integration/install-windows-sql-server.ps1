$ErrorActionPreference = 'Stop'

if ($env:RUNNER_OS -ne 'Windows' -or $env:GITHUB_ACTIONS -ne 'true') {
  throw 'This installer is for a disposable GitHub-hosted Windows runner.'
}

$work = Join-Path $env:RUNNER_TEMP 'stackforge-sql-server'
New-Item -Path $work -ItemType Directory | Out-Null
$iso = Join-Path $work 'SQLServer2022-x64-ENU-Dev.iso'
$uri = 'https://download.microsoft.com/download/3/8/d/38de7036-2433-4207-8eae-06e247e17b25/SQLServer2022-x64-ENU-Dev.iso'
Write-Host 'Downloading the Microsoft SQL Server 2022 Developer ISO.'
curl.exe --fail --location --silent --show-error --retry 2 --max-time 360 --output $iso $uri
if ($LASTEXITCODE -ne 0) { throw "SQL Server media download failed with exit code $LASTEXITCODE." }
Write-Host 'Mounting and verifying the SQL Server installation media.'
$volume = Mount-DiskImage -ImagePath $iso -PassThru | Get-Volume
$setup = "$($volume.DriveLetter):\setup.exe"
if ((Get-AuthenticodeSignature -LiteralPath $setup).Status -ne 'Valid') { throw 'The SQL Server setup signature could not be verified.' }

$operator = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$password = 'Sf1!' + [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(20))
Write-Output "::add-mask::$password"
try {
  $instances = @(@{ Name = 'SFNATIVE'; Port = 15423 }, @{ Name = 'SFVERIFY'; Port = 15424 })
  foreach ($instance in $instances) {
    $name = $instance.Name
    Write-Host "Installing the $name test service."
    $service = 'MSSQL$' + $name
    $arguments = "/Q /ACTION=Install /FEATURES=SQLEngine /INSTANCENAME=$name /SQLSVCACCOUNT=`"NT Service\$service`" " +
      "/SQLSYSADMINACCOUNTS=`"$operator`" /SECURITYMODE=SQL /SAPWD=$password /TCPENABLED=1 /NPENABLED=0 " +
      '/IACCEPTSQLSERVERLICENSETERMS /SUPPRESSPRIVACYSTATEMENTNOTICE /UpdateEnabled=False'
    $install = Start-Process -FilePath $setup -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
    if ($install.ExitCode -notin @(0, 3010)) {
      $summary = 'C:\Program Files\Microsoft SQL Server\160\Setup Bootstrap\Log\Summary.txt'
      Get-Content -LiteralPath $summary | Select-String 'Exit code|Feature:|Status:|Reason for failure|Error description'
      throw "Installing $name failed with exit code $($install.ExitCode)."
    }
    $tcp = "HKLM:\SOFTWARE\Microsoft\Microsoft SQL Server\MSSQL16.$name\MSSQLServer\SuperSocketNetLib\Tcp"
    Set-ItemProperty -LiteralPath $tcp -Name ListenOnAllIPs -Value 0
    $enabled = $false
    foreach ($address in (Get-ChildItem -LiteralPath $tcp | Where-Object PSChildName -Match '^IP\d+$')) {
      $values = Get-ItemProperty -LiteralPath $address.PSPath
      $loopback = $values.IpAddress -eq '127.0.0.1'
      Set-ItemProperty -LiteralPath $address.PSPath -Name Enabled -Value ([int]$loopback)
      if ($loopback) {
        Set-ItemProperty -LiteralPath $address.PSPath -Name TcpDynamicPorts -Value ''
        Set-ItemProperty -LiteralPath $address.PSPath -Name TcpPort -Value ([string]$instance.Port)
        $enabled = $true
      }
    }
    if (!$enabled) { throw "No IPv4 loopback address found for $name." }
    Restart-Service -Name $service
    Write-Host "Started $service on its IPv4 loopback port."
  }
} finally { Dismount-DiskImage -ImagePath $iso }

$client = Get-Command sqlcmd.exe -ErrorAction SilentlyContinue
if (!$client) {
  $clientFile = Get-ChildItem 'C:\Program Files\Microsoft SQL Server\Client SDK' -Filter sqlcmd.exe -Recurse | Select-Object -First 1
  if (!$clientFile) { throw 'SQL Server setup did not provide ODBC sqlcmd.' }
  Add-Content -LiteralPath $env:GITHUB_PATH -Value $clientFile.DirectoryName
}
