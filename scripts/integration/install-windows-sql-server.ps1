$ErrorActionPreference = 'Stop'

if ($env:RUNNER_OS -ne 'Windows' -or $env:GITHUB_ACTIONS -ne 'true') {
  throw 'This installer is for a disposable GitHub-hosted Windows runner.'
}

$work = Join-Path $env:RUNNER_TEMP 'stackforge-sql-server'
New-Item -Path $work -ItemType Directory | Out-Null
$bootstrap = Join-Path $work 'SQL2022-SSEI-Dev.exe'
$uri = 'https://download.microsoft.com/download/c/c/9/cc9c6797-383c-4b24-8920-dc057c1de9d3/SQL2022-SSEI-Dev.exe'
Invoke-WebRequest -Uri $uri -OutFile $bootstrap
if ((Get-FileHash -LiteralPath $bootstrap -Algorithm SHA256).Hash -ne '5D9D277DCCEF80F2395F915664BD8E63FE7496B7B9C005C2F0C78A3C70D03813') {
  throw 'The Microsoft SQL Server 2022 Developer downloader checksum changed.'
}

$download = Start-Process -FilePath $bootstrap -ArgumentList "/Action=Download /Language=en-US /MediaType=ISO /MediaPath=`"$work`" /Quiet" -WindowStyle Hidden -Wait -PassThru
if ($download.ExitCode -ne 0) { throw "SQL Server media download failed with exit code $($download.ExitCode)." }
$iso = @(Get-ChildItem -LiteralPath $work -Filter '*.iso')
if ($iso.Count -ne 1) { throw 'Could not identify the SQL Server Developer ISO.' }
$volume = Mount-DiskImage -ImagePath $iso[0].FullName -PassThru | Get-Volume
$setup = "$($volume.DriveLetter):\setup.exe"
if ((Get-AuthenticodeSignature -LiteralPath $setup).Status -ne 'Valid') { throw 'The SQL Server setup signature could not be verified.' }

$operator = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$password = 'Sf1!' + [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(20))
Write-Output "::add-mask::$password"
try {
  $instances = @(@{ Name = 'SFNATIVE'; Port = 15423 }, @{ Name = 'SFVERIFY'; Port = 15424 })
  foreach ($instance in $instances) {
    $name = $instance.Name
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
  }
} finally { Dismount-DiskImage -ImagePath $iso[0].FullName }

$client = Get-Command sqlcmd.exe -ErrorAction SilentlyContinue
if (!$client) {
  $clientFile = Get-ChildItem 'C:\Program Files\Microsoft SQL Server\Client SDK' -Filter sqlcmd.exe -Recurse | Select-Object -First 1
  if (!$clientFile) { throw 'SQL Server setup did not provide ODBC sqlcmd.' }
  Add-Content -LiteralPath $env:GITHUB_PATH -Value $clientFile.DirectoryName
}
