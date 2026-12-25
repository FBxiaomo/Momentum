# Impose a commit limit on a disposable QA process tree, never on the interactive shell or OS.
[CmdletBinding()] param([Parameter(Mandatory)][string]$RunDir,[ValidatePattern('^[A-Za-z0-9_-]+$')][string]$Variant='optimized',[ValidateSet('100','200')][string]$Size='200',[ValidateRange(768,2048)][int]$CapMiB=1024,[switch]$Worker)
$ErrorActionPreference='Stop'
if(-not $Worker) {
    $env:MOMENTUM_ISOLATED_JOB_WORKER=[guid]::NewGuid().ToString()
    try { & (Get-Process -Id $PID).Path -NoProfile -NonInteractive -File $PSCommandPath -RunDir $RunDir -Variant $Variant -Size $Size -CapMiB $CapMiB -Worker;exit $LASTEXITCODE }
    finally { Remove-Item Env:MOMENTUM_ISOLATED_JOB_WORKER -ErrorAction SilentlyContinue }
}
if(!$env:MOMENTUM_ISOLATED_JOB_WORKER -or [Environment]::CommandLine -notmatch '(?i)-NonInteractive'){throw 'Start the outer script, not the worker.'}
Remove-Item Env:MOMENTUM_ISOLATED_JOB_WORKER
$RunDir=(Resolve-Path -LiteralPath $RunDir).Path
$electron=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../node_modules/electron/dist/electron.exe')).Path
$runner=Join-Path $PSScriptRoot 'scale-host.cjs'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.ComponentModel;
public static class GraphQaJob {
 [StructLayout(LayoutKind.Sequential)] public struct Basic {public long PerProcessTime,PerJobTime;public uint Flags;public UIntPtr MinWS,MaxWS;public uint ActiveLimit;public UIntPtr Affinity;public uint Priority,Scheduling;}
 [StructLayout(LayoutKind.Sequential)] public struct IO {public ulong ReadOps,WriteOps,OtherOps,ReadBytes,WriteBytes,OtherBytes;}
 [StructLayout(LayoutKind.Sequential)] public struct Extended {public Basic Basic;public IO IO;public UIntPtr ProcessLimit,JobLimit,PeakProcessCommit,PeakJobCommit;}
 [StructLayout(LayoutKind.Sequential)] public struct Accounting {public long User,Kernel,PeriodUser,PeriodKernel;public uint Faults,TotalProcesses,ActiveProcesses,TerminatedProcesses;}
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr sa,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr j,int type,ref Extended value,uint length);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr j,int type,out Extended v,uint length,IntPtr ret);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr j,int type,out Accounting v,uint length,IntPtr ret);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr j,IntPtr process);
 [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
 static void Check(bool ok){if(!ok)throw new Win32Exception(Marshal.GetLastWin32Error());}
 public static IntPtr Start(ulong limit){var job=CreateJobObject(IntPtr.Zero,null);Check(job!=IntPtr.Zero);var v=new Extended();v.Basic.Flags=0x200;v.JobLimit=(UIntPtr)limit;
 Check(SetInformationJobObject(job,9,ref v,(uint)Marshal.SizeOf(typeof(Extended))));Check(AssignProcessToJobObject(job,GetCurrentProcess()));return job;}
 public static Extended Read(IntPtr job){Extended e;Check(QueryInformationJobObject(job,9,out e,(uint)Marshal.SizeOf(typeof(Extended)),IntPtr.Zero));return e;}
 public static Accounting Count(IntPtr job){Accounting a;Check(QueryInformationJobObject(job,1,out a,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero));return a;}
}
'@
$job=[GraphQaJob]::Start([uint64]$CapMiB*1MB)
$env:GH_QA_LOW_MEMORY='1'
# Enable additional gesture acceptance separately (GH_QA_VERIFY_ANCHOR=1), not in a timed A/B run.
if($Variant -eq 'baseline'){Remove-Item Env:GH_QA_VERIFY_ANCHOR -ErrorAction SilentlyContinue}
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
# Wait explicitly: Windows GUI binaries do not always block when invoked from a shell.
$argsForElectron=@(('"'+$runner+'"'),('"'+$RunDir+'"'),$Variant,$Size)
$p=Start-Process -FilePath $electron -ArgumentList $argsForElectron -PassThru -WindowStyle Hidden
$points=[Collections.Generic.List[object]]::new()
$deadline=[DateTime]::UtcNow.AddSeconds(150)
while(!$p.WaitForExit(120)){
    $peak=[GraphQaJob]::Read($job).PeakJobCommit.ToUInt64()
    if(!$points.Count -or $peak -gt $points[$points.Count-1].peak+8MB){
        $points.Add(@{epoch=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();peak=$peak})
    }
    if([DateTime]::UtcNow -gt $deadline){$p.Kill($true);throw 'Timed out waiting for isolated Electron'}
}
$ext=[GraphQaJob]::Read($job);$info=[GraphQaJob]::Count($job)
$result=[ordered]@{kind='Windows Job Object aggregate commit budget (not physical system RAM)';variant=$Variant;branches=[int]$Size;exitCode=$p.ExitCode;limitBytes=$ext.JobLimit.ToUInt64();peakCommitBytes=$ext.PeakJobCommit.ToUInt64();jobProcesses=$info.TotalProcesses;peakSteps=$points}
if($result.limitBytes -ne [uint64]$CapMiB*1MB -or $result.jobProcesses -lt 3 -or $result.peakCommitBytes -le 0){throw 'Could not verify job limit and descendants'}
$result|ConvertTo-Json|Set-Content -Encoding utf8 (Join-Path (Join-Path $RunDir $Variant) "$Size-job.json")
$result|ConvertTo-Json
exit $p.ExitCode
