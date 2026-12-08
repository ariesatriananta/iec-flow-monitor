"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { AdminLayout } from '@/components/layout/AdminLayout';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Calendar } from '@/components/ui/calendar';
import { Textarea } from '@/components/ui/textarea';
import {
  Plus,
  Search,
  MoreHorizontal,
  Eye,
  Pencil,
  XCircle,
  RotateCcw,
  Download,
  FileText,
  CalendarIcon,
  Check,
  ChevronsUpDown,
  Filter,
} from 'lucide-react';
import { fetchClients } from '@/lib/api/clients';
import { createContract, fetchContracts, fetchProposalNumberOptions, updateContract, type ProposalNumberOptions } from '@/lib/api/contracts';
import type { Client, Contract, ServiceCode, PaymentStatus, ContractStatus } from '@/types';
import { formatCurrency, formatDate, generateProposalNumber } from '@/lib/numbering';
import { useToast } from '@/hooks/use-toast';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';
import * as XLSX from 'xlsx';

export default function Contracts() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [clientPickerOpen, setClientPickerOpen] = useState(false);
  const [editingContract, setEditingContract] = useState<Contract | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(20);
  const [numberOptions, setNumberOptions] = useState<ProposalNumberOptions | null>(null);
  const [numberOptionsDate, setNumberOptionsDate] = useState('');
  const [selectedSeqNo, setSelectedSeqNo] = useState<number | null>(null);
  const [numberOptionsLoading, setNumberOptionsLoading] = useState(false);
  const [numberOptionsError, setNumberOptionsError] = useState('');
  const [numberNotice, setNumberNotice] = useState('');
  const [numberRefresh, setNumberRefresh] = useState(0);
  const numberRequest = useRef(0);
  const submitLock = useRef(false);

  const searchQuery = searchParams.get('q') ?? '';
  const filterStatus = (searchParams.get('status') ?? 'ALL') as PaymentStatus | 'ALL';
  const filterClientId = searchParams.get('client') ?? 'ALL';

  // Form state
  const [formData, setFormData] = useState({
    clientId: '',
    proposalDate: new Date(),
    serviceCode: 'A' as ServiceCode,
    contractTitle: '',
    contractValue: '',
    notes: '',
  });

  const proposalDateKey = formData.proposalDate.toISOString();
  const proposalYear = Number(new Intl.DateTimeFormat('en', { timeZone: 'Asia/Jakarta', year: 'numeric' }).format(formData.proposalDate));
  const loadNumberOptions = useCallback(async (dateKey: string, afterSeqNo?: number, previousNextSeqNo?: number | null) => {
    const requestId = ++numberRequest.current;
    setNumberOptionsLoading(true);
    setNumberOptionsError('');
    if (afterSeqNo === undefined) {
      setNumberOptions(null);
      setNumberOptionsDate('');
      setSelectedSeqNo(null);
    }
    try {
      const result = await fetchProposalNumberOptions(new Date(dateKey), { afterSeqNo, limit: 100 });
      if (requestId !== numberRequest.current) return;
      setNumberOptions((previous) => {
        if (afterSeqNo === undefined || !previous) return result;
        // NEXT appears on every page; retain it only once and use the latest value.
        const items = new Map(previous.items.filter((item) => item.kind === 'GAP').map((item) => [item.seqNo, item]));
        for (const item of result.items) items.set(item.seqNo, item);
        return { ...result, items: [...items.values()].sort((a, b) => a.seqNo - b.seqNo) };
      });
      setNumberOptionsDate(dateKey);
      if (afterSeqNo === undefined) setSelectedSeqNo(result.nextSeqNo);
      else if (previousNextSeqNo !== result.nextSeqNo) {
        setSelectedSeqNo((current) => current === previousNextSeqNo ? result.nextSeqNo : current);
        setNumberNotice('Daftar nomor diperbarui. Nomor berikutnya telah berubah; periksa kembali pilihan sebelum menyimpan.');
      }
    } catch {
      if (requestId === numberRequest.current) setNumberOptionsError('Gagal memuat pilihan nomor. Coba lagi sebelum menyimpan.');
    } finally {
      if (requestId === numberRequest.current) setNumberOptionsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isDialogOpen && !editingContract) void loadNumberOptions(proposalDateKey);
    return () => { numberRequest.current += 1; };
  }, [isDialogOpen, editingContract, proposalDateKey, numberRefresh, loadNumberOptions]);

  const numberSelectionReady = !numberOptionsLoading && !numberOptionsError &&
    numberOptionsDate === proposalDateKey && numberOptions?.year === proposalYear &&
    selectedSeqNo !== null && numberOptions.items.some((item) => item.seqNo === selectedSeqNo);

  const filteredContracts = contracts
    .filter((contract) => {
      const matchesSearch =
        contract.proposalNumber.toLowerCase().includes(searchQuery.toLowerCase()) ||
        contract.client?.name.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesStatus = filterStatus === 'ALL' || contract.paymentStatus === filterStatus;
      const matchesClient =
        filterClientId === 'ALL' || contract.clientId === filterClientId;
      return matchesSearch && matchesStatus && matchesClient;
    })
    .sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );

  useEffect(() => {
    let active = true;
    const loadData = async () => {
      try {
        const [contractData, clientData] = await Promise.all([
          fetchContracts(),
          fetchClients(),
        ]);
        if (!active) return;
        setContracts(contractData);
        setClients(clientData);
      } catch (error) {
        console.error(error);
      } finally {
        if (active) setIsLoading(false);
      }
    };
    loadData();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    setVisibleCount(20);
  }, [searchQuery, filterStatus, filterClientId]);

  const setQueryParam = (key: string, value: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (!value || value === 'ALL') {
      params.delete(key);
    } else {
      params.set(key, value);
    }
    const nextQuery = params.toString();
    const nextUrl = nextQuery ? `${pathname}?${nextQuery}` : pathname;
    router.replace(nextUrl, { scroll: false });
  };

  const clientOptions = clients
    .filter((client) => client.name)
    .map((client) => ({ id: client.id, name: client.name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const visibleContracts = filteredContracts.slice(0, visibleCount);

  const resetForm = () => {
    numberRequest.current += 1;
    setNumberOptions(null);
    setNumberOptionsDate('');
    setSelectedSeqNo(null);
    setNumberOptionsError('');
    setNumberNotice('');
    setFormData({
      clientId: '',
      proposalDate: new Date(),
      serviceCode: 'A',
      contractTitle: '',
      contractValue: '',
      notes: '',
    });
    setEditingContract(null);
  };

  const handleOpenDialog = (contract?: Contract) => {
    setClientPickerOpen(false);
    if (contract) {
      setActionLoadingId(contract.id);
      setEditingContract(contract);
      setFormData({
        clientId: contract.clientId,
        proposalDate: new Date(contract.proposalDate),
        serviceCode: contract.serviceCode,
        contractTitle: contract.contractTitle || '',
        contractValue: contract.contractValue.toString(),
        notes: contract.notes || '',
      });
    } else {
      resetForm();
      setActionLoadingId(null);
    }
    setIsDialogOpen(true);
  };

  const handleDialogOpenChange = (open: boolean) => {
    if (isSubmitting) return;
    setIsDialogOpen(open);
    if (!open) {
      setActionLoadingId(null);
    }
  };

  const getPreviewEngagementNo = (clientId: string, serviceCode: ServiceCode) => {
    if (!clientId) return 1;
    const clientContracts = contracts.filter(
      (c) => c.clientId === clientId && c.serviceCode === serviceCode
    );
    if (clientContracts.length === 0) return 1;
    return Math.max(...clientContracts.map((c) => c.engagementNo)) + 1;
  };

  const previewProposalNumber = editingContract
    ? editingContract.proposalNumber
    : formData.clientId && numberOptionsDate === proposalDateKey && selectedSeqNo !== null
      ? generateProposalNumber({
          seqNo: selectedSeqNo,
          serviceCode: formData.serviceCode,
          engagementNo: getPreviewEngagementNo(formData.clientId, formData.serviceCode),
          proposalDate: formData.proposalDate,
        })
      : '';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLock.current || (!editingContract && !numberSelectionReady)) return;
    submitLock.current = true;
    setIsSubmitting(true);

    try {
      const client = clients.find((c) => c.id === formData.clientId);
      if (!client) {
        toast({
          title: 'Error',
          description: 'Pilih client terlebih dahulu',
          variant: 'destructive',
        });
        return;
      }

      const contractValue = parseFloat(formData.contractValue.replace(/[^0-9]/g, ''));
      if (isNaN(contractValue) || contractValue <= 0) {
        toast({
          title: 'Error',
          description: 'Masukkan nilai kontrak yang valid',
          variant: 'destructive',
        });
        return;
      }

      if (editingContract) {
        // Update existing contract
        const updated = await updateContract(editingContract.id, {
          clientId:
            editingContract.status === 'VOID' &&
            formData.clientId !== editingContract.clientId
              ? formData.clientId
              : undefined,
          contractTitle: formData.contractTitle,
          contractValue,
          notes: formData.notes,
        });
        setContracts(
          contracts.map((c) =>
            c.id === updated.id ? { ...updated, client } : c
          )
        );
        toast({
          title: 'Success',
          description: 'Contract berhasil diupdate',
        });
      } else {
        // Create new contract

        const created = await createContract({
          proposalDate: formData.proposalDate,
          selectedSeqNo: selectedSeqNo!,
          clientId: formData.clientId,
          serviceCode: formData.serviceCode,
          contractTitle: formData.contractTitle,
          contractValue,
          paymentStatus: 'UNPAID',
          status: 'ACTIVE',
          notes: formData.notes,
        });
        setContracts([...contracts, { ...created, client }]);
        toast({
          title: 'Success',
          description: `Contract ${created.proposalNumber} berhasil dibuat`,
        });
      }

      setIsDialogOpen(false);
      setActionLoadingId(null);
      resetForm();
    } catch (error) {
      // requestJson currently exposes API error JSON through Error.message.
      let apiCode: string | undefined;
      try { apiCode = JSON.parse(error instanceof Error ? error.message : '').code; } catch { /* Non-JSON network error. */ }
      if (!editingContract && apiCode === 'PROPOSAL_SEQUENCE_CONFLICT') {
        setNumberNotice('Nomor pilihan sudah dipakai pengguna lain. Pilihan dimuat ulang dan kembali ke nomor berikutnya; periksa nomor lalu simpan kembali. Isian lain tetap tersimpan.');
        setSelectedSeqNo(null);
        setNumberOptionsDate('');
        setNumberRefresh((value) => value + 1);
      }
      toast({
        title: 'Error',
        description: apiCode === 'PROPOSAL_SEQUENCE_CONFLICT'
          ? 'Nomor sudah terpakai. Periksa pilihan nomor terbaru sebelum menyimpan kembali.'
          : editingContract ? 'Gagal update contract' : 'Gagal membuat contract',
        variant: 'destructive',
      });
    } finally {
      submitLock.current = false;
      setIsSubmitting(false);
    }
  };

  const handleVoidContract = async (contract: Contract) => {
    setActionLoadingId(contract.id);
    try {
      const updated = await updateContract(contract.id, {
        status: 'VOID',
      });
      setContracts(
        contracts.map((c) =>
          c.id === updated.id ? { ...updated, client: c.client } : c
        )
      );
      toast({
        title: 'Contract Voided',
        description: `Contract ${contract.proposalNumber} telah di-void`,
      });
    } catch (error) {
      toast({
        title: 'Error',
        description: 'Gagal void contract',
        variant: 'destructive',
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleReactivateContract = async (contract: Contract) => {
    setActionLoadingId(contract.id);
    try {
      const updated = await updateContract(contract.id, {
        status: 'ACTIVE',
      });
      setContracts(
        contracts.map((c) =>
          c.id === updated.id ? { ...updated, client: c.client } : c
        )
      );
      toast({
        title: 'Contract Reactivated',
        description: `Contract ${contract.proposalNumber} telah diaktifkan kembali`,
      });
    } catch (error) {
      toast({
        title: 'Error',
        description: 'Gagal re-activate contract',
        variant: 'destructive',
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleExportExcel = () => {
    const rows = filteredContracts.map((contract) => ({
      'No. Proposal/Kontrak': contract.proposalNumber,
      'Tanggal Proposal': formatDate(new Date(contract.proposalDate)),
      'Nama Client': contract.client?.name ?? '',
      'Nama Service (A - audit / B-non audit)':
        contract.serviceCode === 'A' ? 'A - Audit' : 'B - Non Audit',
      'Engagement No': contract.engagementNo,
      'Contract Title': contract.contractTitle ?? '',
      'Contract Value': Number(contract.contractValue),
      'Payment Status': contract.paymentStatus,
      'Proposal Status': contract.status,
      created_at: formatDate(new Date(contract.createdAt)),
      updated_at: formatDate(new Date(contract.updatedAt)),
    }));
    const worksheet = XLSX.utils.json_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Contracts');
    const fileName = `contracts-${new Date().toISOString().slice(0, 10)}.xlsx`;
    XLSX.writeFile(workbook, fileName, { bookType: 'xlsx' });
    toast({
      title: 'Export Excel',
      description: 'File Excel sudah diunduh.',
    });
  };

  const getPaymentStatusColor = (status: PaymentStatus) => {
    switch (status) {
      case 'PAID':
        return 'bg-success text-success-foreground';
      case 'PARTIAL':
        return 'bg-warning text-warning-foreground';
      default:
        return 'bg-muted text-muted-foreground';
    }
  };

  const getContractStatusColor = (status: ContractStatus) => {
    switch (status) {
      case 'ACTIVE':
        return 'bg-success text-success-foreground';
      case 'VOID':
        return 'bg-destructive text-destructive-foreground';
      case 'CANCELLED':
        return 'bg-muted text-muted-foreground';
      default:
        return '';
    }
  };

  if (isLoading) {
    return (
      <AdminLayout title="Contracts">
        <ContractsSkeleton />
      </AdminLayout>
    );
  }

  return (
    <AdminLayout title="Contracts">
      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0 pb-4 md:flex-row md:items-center md:justify-between">
          <CardTitle className="text-xl">Daftar Contracts</CardTitle>
          <div className="grid w-full gap-2 md:w-auto md:grid-cols-2 md:items-center md:gap-2">
            <Button variant="outline" onClick={handleExportExcel} className="w-full">
              <Download className="w-4 h-4 mr-2" />
              Export Excel
            </Button>
            <Button onClick={() => handleOpenDialog()} className="w-full">
              <Plus className="w-4 h-4 mr-2" />
              Tambah Contract
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {/* Filters */}
          <div className="flex flex-col gap-3 mb-4 md:flex-row md:items-center md:gap-4">
            <div className="relative w-full md:flex-1 md:max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="Cari nomor atau client..."
                value={searchQuery}
                onChange={(e) => setQueryParam('q', e.target.value.trim())}
                className="pl-9"
              />
            </div>
            <Select
              value={filterClientId}
              onValueChange={(value) => setQueryParam('client', value)}
            >
              <SelectTrigger className="w-full md:w-[220px]">
                <Filter className="w-4 h-4 mr-2" />
                <SelectValue placeholder="Filter client" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">Semua Client</SelectItem>
                {clientOptions.map((client) => (
                  <SelectItem key={client.id} value={client.id}>
                    {client.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={filterStatus}
              onValueChange={(value) => setQueryParam('status', value)}
            >
              <SelectTrigger className="w-full md:w-[180px]">
                <Filter className="w-4 h-4 mr-2" />
                <SelectValue placeholder="Payment Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">Semua Status</SelectItem>
                <SelectItem value="UNPAID">Unpaid</SelectItem>
                <SelectItem value="PARTIAL">Partial</SelectItem>
                <SelectItem value="PAID">Paid</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Table */}
          <div className="rounded-md border">
            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>No. Proposal</TableHead>
                    <TableHead>Tanggal</TableHead>
                    <TableHead>Client</TableHead>
                    <TableHead>Service</TableHead>
                    <TableHead className="text-right">Nilai</TableHead>
                    <TableHead>Payment</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="w-[50px]"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredContracts.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={8} className="text-center py-8">
                        <div className="flex flex-col items-center gap-2 text-muted-foreground">
                          <FileText className="w-8 h-8" />
                          <p>Tidak ada contract ditemukan</p>
                        </div>
                      </TableCell>
                    </TableRow>
                  ) : (
                    visibleContracts.map((contract) => (
                      <TableRow key={contract.id} className="cursor-pointer hover:bg-muted/50">
                        <TableCell className="font-mono text-sm font-medium">
                          {contract.proposalNumber}
                        </TableCell>
                        <TableCell>{formatDate(new Date(contract.proposalDate))}</TableCell>
                        <TableCell>
                          <div>
                            <p className="font-medium">{contract.client?.name}</p>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{contract.serviceCode}</Badge>
                        </TableCell>
                        <TableCell className="text-right font-medium">
                          {formatCurrency(contract.contractValue)}
                        </TableCell>
                        <TableCell>
                          <Badge className={getPaymentStatusColor(contract.paymentStatus)}>
                            {contract.paymentStatus}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className={getContractStatusColor(contract.status)}
                          >
                            {contract.status}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                disabled={actionLoadingId === contract.id}
                              >
                                {actionLoadingId === contract.id ? (
                                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                                ) : (
                                  <MoreHorizontal className="w-4 h-4" />
                                )}
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                onClick={() => {
                                  setActionLoadingId(contract.id);
                                  router.push(`/contracts/${contract.id}`);
                                }}
                              >
                                <Eye className="w-4 h-4 mr-2" />
                                View Detail
                              </DropdownMenuItem>
                              {contract.status === 'ACTIVE' && (
                                <>
                                  <DropdownMenuItem
                                    onClick={() => handleOpenDialog(contract)}
                                  >
                                    <Pencil className="w-4 h-4 mr-2" />
                                    Edit
                                  </DropdownMenuItem>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem
                                    className="text-destructive"
                                    onClick={() => handleVoidContract(contract)}
                                  >
                                    <XCircle className="w-4 h-4 mr-2" />
                                    Void Contract
                                  </DropdownMenuItem>
                                </>
                              )}
                              {contract.status === 'VOID' && (
                                <>
                                  <DropdownMenuItem
                                    onClick={() => handleOpenDialog(contract)}
                                  >
                                    <Pencil className="w-4 h-4 mr-2" />
                                    Edit
                                  </DropdownMenuItem>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem
                                    onClick={() => handleReactivateContract(contract)}
                                  >
                                    <RotateCcw className="w-4 h-4 mr-2" />
                                    Reactivate
                                  </DropdownMenuItem>
                                </>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
            <div className="space-y-3 p-4 md:hidden">
              {filteredContracts.length === 0 ? (
                <div className="flex flex-col items-center gap-2 text-muted-foreground py-8">
                  <FileText className="w-8 h-8" />
                  <p>Tidak ada contract ditemukan</p>
                </div>
              ) : (
                visibleContracts.map((contract) => (
                  <div key={contract.id} className="rounded-lg border p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-2">
                        <div>
                          <p className="text-xs text-muted-foreground">No. Proposal</p>
                          <p className="font-mono text-sm font-medium">
                            {contract.proposalNumber}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">Client</p>
                          <p className="text-sm">{contract.client?.name}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="outline">{contract.serviceCode}</Badge>
                          <Badge className={getPaymentStatusColor(contract.paymentStatus)}>
                            {contract.paymentStatus}
                          </Badge>
                          <Badge
                            variant="outline"
                            className={getContractStatusColor(contract.status)}
                          >
                            {contract.status}
                          </Badge>
                        </div>
                      </div>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={actionLoadingId === contract.id}
                          >
                            {actionLoadingId === contract.id ? (
                              <span className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                            ) : (
                              <MoreHorizontal className="w-4 h-4" />
                            )}
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onClick={() => {
                              setActionLoadingId(contract.id);
                              router.push(`/contracts/${contract.id}`);
                            }}
                          >
                            <Eye className="w-4 h-4 mr-2" />
                            View Detail
                          </DropdownMenuItem>
                          {contract.status === 'ACTIVE' && (
                            <>
                              <DropdownMenuItem
                                onClick={() => handleOpenDialog(contract)}
                              >
                                <Pencil className="w-4 h-4 mr-2" />
                                Edit
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                className="text-destructive"
                                onClick={() => handleVoidContract(contract)}
                              >
                                <XCircle className="w-4 h-4 mr-2" />
                                Void Contract
                              </DropdownMenuItem>
                            </>
                          )}
                          {contract.status === 'VOID' && (
                            <>
                              <DropdownMenuItem
                                onClick={() => handleOpenDialog(contract)}
                              >
                                <Pencil className="w-4 h-4 mr-2" />
                                Edit
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                onClick={() => handleReactivateContract(contract)}
                              >
                                <RotateCcw className="w-4 h-4 mr-2" />
                                Reactivate
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    <div className="mt-3 flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">
                        {formatDate(new Date(contract.proposalDate))}
                      </span>
                      <span className="font-medium">
                        {formatCurrency(contract.contractValue)}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
            {visibleContracts.length < filteredContracts.length && (
              <div className="flex justify-center p-4">
                <Button
                  variant="outline"
                  onClick={() => setVisibleCount((prev) => prev + 20)}
                >
                  Load More
                </Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Create/Edit Dialog */}
      <Dialog open={isDialogOpen} onOpenChange={handleDialogOpenChange}>
        <DialogContent className="sm:max-w-[600px]">
          <form onSubmit={handleSubmit}>
            <DialogHeader>
              <DialogTitle>
                {editingContract ? 'Edit Contract' : 'Tambah Contract Baru'}
              </DialogTitle>
              <DialogDescription>
                {editingContract
                  ? 'Update informasi contract'
                  : 'Buat proposal/contract baru. Pilih nomor berikutnya atau nomor kosong yang tersedia.'}
              </DialogDescription>
            </DialogHeader>
            <fieldset disabled={isSubmitting} className="grid min-w-0 gap-4 py-4">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="client">Client *</Label>
                  <Popover open={clientPickerOpen} onOpenChange={setClientPickerOpen} modal>
                    <PopoverTrigger asChild>
                      <Button type="button" id="client" variant="outline" role="combobox" aria-expanded={clientPickerOpen} aria-required="true"
                        disabled={isSubmitting || (!!editingContract && editingContract.status !== 'VOID')}
                        className="h-auto min-h-10 w-full justify-between whitespace-normal text-left font-normal">
                        <span className="min-w-0 break-words">{clients.find((client) => client.id === formData.clientId)?.name || 'Pilih Client'}</span>
                        <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
                      <Command>
                        <CommandInput placeholder="Cari nama atau kode client..." />
                        <CommandList>
                          <CommandEmpty>Client tidak ditemukan.</CommandEmpty>
                          <CommandGroup>
                        {clients
                          .filter((c) => c.isActive || c.id === formData.clientId)
                          .map((client) => (
                            <CommandItem key={client.id} value={`${client.name} ${client.code} ${client.id}`}
                              onSelect={() => { setFormData({ ...formData, clientId: client.id }); setClientPickerOpen(false); }}>
                              <Check className={cn('mr-2 h-4 w-4 shrink-0', formData.clientId === client.id ? 'opacity-100' : 'opacity-0')} />
                              {client.name}
                            </CommandItem>
                          ))}
                          </CommandGroup>
                        </CommandList>
                      </Command>
                    </PopoverContent>
                  </Popover>
                  {editingContract?.status === 'VOID' && (
                    <p className="text-xs text-muted-foreground">
                      Client dapat diganti karena kontrak berstatus VOID.
                    </p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label>Tanggal Proposal *</Label>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        className={cn(
                          'w-full justify-start text-left font-normal',
                          !formData.proposalDate && 'text-muted-foreground'
                        )}
                        disabled={isSubmitting || !!editingContract}
                      >
                        <CalendarIcon className="mr-2 h-4 w-4" />
                        {formData.proposalDate
                          ? format(formData.proposalDate, 'dd/MM/yyyy')
                          : 'Pilih tanggal'}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="start">
                      <Calendar
                        mode="single"
                        selected={formData.proposalDate}
                        onSelect={(date) =>
                          date && !isSubmitting && setFormData({ ...formData, proposalDate: date })
                        }
                        disabled={isSubmitting}
                        initialFocus
                        className="pointer-events-auto"
                      />
                    </PopoverContent>
                  </Popover>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="serviceCode">Service Code *</Label>
                  <Select
                    value={formData.serviceCode}
                    onValueChange={(value) =>
                      setFormData({ ...formData, serviceCode: value as ServiceCode })
                    }
                    disabled={isSubmitting || !!editingContract}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="A">A (Audit)</SelectItem>
                      <SelectItem value="B">B (Non-Audit)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="contractValue">Nilai Kontrak (excl. PPN) *</Label>
                  <Input
                    id="contractValue"
                    value={formData.contractValue}
                    onChange={(e) => {
                      const value = e.target.value.replace(/[^0-9]/g, '');
                      setFormData({ ...formData, contractValue: value });
                    }}
                    placeholder="150000000"
                    required
                  />
                </div>
              </div>
              {!editingContract && (
                <div className="space-y-2" aria-busy={numberOptionsLoading}>
                  <Label htmlFor="proposal-sequence">Nomor Proposal *</Label>
                  <Select
                    value={numberOptionsDate === proposalDateKey && selectedSeqNo !== null ? String(selectedSeqNo) : ''}
                    onValueChange={(value) => {
                      // The native select bridge can emit an empty value while async options mount.
                      const seqNo = Number(value);
                      if (value && numberOptions?.items.some((item) => item.seqNo === seqNo)) setSelectedSeqNo(seqNo);
                    }}
                    disabled={isSubmitting || numberOptionsLoading || !!numberOptionsError || numberOptionsDate !== proposalDateKey || !numberOptions?.items.length}
                  >
                    <SelectTrigger id="proposal-sequence" aria-required="true" aria-describedby="proposal-number-help proposal-number-status">
                      <SelectValue placeholder={numberOptionsLoading || numberOptionsDate !== proposalDateKey ? 'Memuat pilihan nomor...' : 'Pilih nomor proposal'} />
                    </SelectTrigger>
                    <SelectContent>
                      {numberOptions?.items.map((item) => (
                        <SelectItem key={item.seqNo} value={String(item.seqNo)}>
                          P.{String(item.seqNo).padStart(3, '0')} — {item.kind === 'NEXT' ? 'Nomor berikutnya' : 'Nomor kosong'}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p id="proposal-number-help" className="text-xs text-muted-foreground">
                    Pilihan tahun {proposalYear} (WIB). Default nomor berikutnya; nomor kosong dapat dipilih ulang. Nomor belum dicadangkan sampai berhasil disimpan.
                  </p>
                  <div id="proposal-number-status" className="space-y-2 text-sm">
                    {numberOptionsLoading && <p role="status" className="text-muted-foreground">Memuat pilihan nomor...</p>}
                    {numberOptionsError && (
                      <div role="alert" className="space-y-2">
                        <p className="text-destructive">{numberOptionsError}</p>
                        <Button type="button" variant="outline" size="sm" disabled={isSubmitting || numberOptionsLoading} onClick={() => setNumberRefresh((value) => value + 1)}>Coba lagi</Button>
                      </div>
                    )}
                    {numberNotice && <p role="alert" className="text-amber-700 dark:text-amber-400">{numberNotice}</p>}
                    {!numberOptionsLoading && !numberOptionsError && numberOptionsDate === proposalDateKey && numberOptions?.items.length === 0 && (
                      <p role="status" className="text-destructive">Tidak ada nomor tersedia untuk tahun ini.</p>
                    )}
                  </div>
                  {numberOptionsDate === proposalDateKey && numberOptions?.hasMore && numberOptions.nextAfterSeqNo !== null && !numberOptionsError && (
                    <Button type="button" variant="outline" size="sm" disabled={isSubmitting || numberOptionsLoading}
                      onClick={() => void loadNumberOptions(proposalDateKey, numberOptions.nextAfterSeqNo!, numberOptions.nextSeqNo)}>
                      {numberOptionsLoading ? 'Memuat...' : 'Muat nomor kosong lainnya'}
                    </Button>
                  )}
                </div>
              )}
              <div className="space-y-1">
                <Label>Preview Nomor Kontrak</Label>
                {!editingContract && <p className="text-xs text-muted-foreground">Preview mengikuti nomor pilihan. Server memvalidasi ketersediaannya saat disimpan.</p>}
                <p className="text-sm text-muted-foreground">
                  {previewProposalNumber || 'Pilih client dan nomor proposal untuk melihat preview'}
                </p>
                <p className="text-xs text-muted-foreground">
                  {editingContract ? 'Nomor kontrak existing tidak berubah.' : 'Engagement dan nomor lengkap final ditentukan server saat simpan.'}
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="contractTitle">Judul Kontrak</Label>
                <Input
                  id="contractTitle"
                  value={formData.contractTitle}
                  onChange={(e) =>
                    setFormData({ ...formData, contractTitle: e.target.value })
                  }
                  placeholder="Audit Laporan Keuangan 2024"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="notes">Notes</Label>
                <Textarea
                  id="notes"
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                  placeholder="Catatan tambahan..."
                  rows={3}
                />
              </div>
            </fieldset>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleDialogOpenChange(false)}
              >
                Batal
              </Button>
              <Button type="submit" disabled={isSubmitting || (!editingContract && !numberSelectionReady)}>
                {isSubmitting ? (
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-primary-foreground border-t-transparent" />
                ) : (
                  editingContract ? 'Update' : 'Buat Contract'
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </AdminLayout>
  );
}

function ContractsSkeleton() {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-4">
        <Skeleton className="h-6 w-44" />
        <div className="flex items-center gap-2">
          <Skeleton className="h-9 w-28" />
          <Skeleton className="h-9 w-36" />
        </div>
      </CardHeader>
      <CardContent>
        <div className="flex items-center gap-4 mb-4">
          <Skeleton className="h-10 w-full max-w-sm" />
          <Skeleton className="h-10 w-44" />
        </div>
        <div className="rounded-md border">
          <div className="space-y-3 p-4">
            {Array.from({ length: 6 }).map((_, index) => (
              <Skeleton key={index} className="h-6 w-full" />
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
